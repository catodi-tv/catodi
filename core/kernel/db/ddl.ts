// DDL from the Drizzle schema: the statements that create every enum, table, constraint and index on an empty
// database (no migrations until v1, principle 5). Names are never schema-qualified, so the same statements build the
// tables in whatever schema `search_path` points at: the household's database, or one test file's own schema.
// A raw `sql` statement in a schema runs before the tables (text search configurations an index needs).
// ponytail: covers what Catodi's tables use (enums, defaults, identity, generated columns, keys, checks, foreign keys,
// indexes). Views, sequences, policies and pgSchema tables throw; add them when a module needs one.
import { is, SQL } from "drizzle-orm";
import {
  type AnyPgColumn,
  getTableConfig,
  type IndexedColumn,
  isPgEnum,
  PgDialect,
  PgTable,
} from "drizzle-orm/pg-core";

const q = (name: string) => `"${name.replaceAll('"', '""')}"`;
const lit = (s: string) => `'${s.replaceAll("'", "''")}'`;
/**
 * An SQL fragment with values inlined and columns unqualified, as DDL needs them. A fresh dialect each time: a
 * dialect caches column names per table name, so a shared one renders a column of another schema's same-named table
 * as `undefined` (two schemas with a "person" table in one process).
 */
const render = (s: SQL) => new PgDialect().sqlToQuery(s.inlineParams(), "indexes").sql;

function defaultOf(col: AnyPgColumn, where: string): string {
  const v = col.default;
  if (is(v, SQL)) return render(v);
  if (typeof v === "string") return lit(v);
  if (typeof v === "number" || typeof v === "bigint" || typeof v === "boolean") return String(v);
  if (v instanceof Date) return lit(v.toISOString());
  if (col.dataType === "json") return `${lit(JSON.stringify(v))}::${col.getSQLType()}`;
  throw new Error(`${where}: write this default as sql\`…\``);
}

function columnDef(col: AnyPgColumn, table: string): string {
  const where = `column ${table}.${col.name}`;
  let def = `${q(col.name)} ${col.getSQLType()}`;
  if (col.primary) def += " PRIMARY KEY";
  if (col.notNull && !col.primary) def += " NOT NULL";
  if (col.generatedIdentity)
    def += ` GENERATED ${col.generatedIdentity.type === "always" ? "ALWAYS" : "BY DEFAULT"} AS IDENTITY`;
  if (col.generated) {
    const g = col.generated.as;
    def += ` GENERATED ALWAYS AS (${is(g, SQL) ? render(g) : typeof g === "function" ? render(g() as SQL) : g}) STORED`;
  } else if (col.hasDefault && col.default !== undefined) def += ` DEFAULT ${defaultOf(col, where)}`;
  if (col.isUnique)
    def += ` CONSTRAINT ${q(col.uniqueName ?? `${table}_${col.name}_unique`)} UNIQUE${col.uniqueType === "not distinct" ? " NULLS NOT DISTINCT" : ""}`;
  return def;
}

/** The statements, in order, that create the schema on an empty database. */
export function ddl(schema: Record<string, unknown>): string[] {
  const enums: string[] = [];
  const tables: string[] = [];
  const later: string[] = [];
  for (const [key, value] of Object.entries(schema)) {
    if (isPgEnum(value)) {
      enums.push(`CREATE TYPE ${q(value.enumName)} AS ENUM (${value.enumValues.map(lit).join(", ")})`);
      continue;
    }
    if (is(value, SQL)) {
      enums.push(render(value));
      continue;
    }
    if (!is(value, PgTable)) continue;
    const t = getTableConfig(value);
    if (t.schema) throw new Error(`table ${t.name} (${key}): pgSchema tables are not supported; use pgTable`);
    if (t.policies.length || t.enableRLS) throw new Error(`table ${t.name}: row-level security is not supported`);
    const parts = t.columns.map((c) => columnDef(c, t.name));
    for (const pk of t.primaryKeys)
      parts.push(`CONSTRAINT ${q(pk.getName())} PRIMARY KEY (${pk.columns.map((c) => q(c.name)).join(", ")})`);
    for (const uq of t.uniqueConstraints)
      parts.push(
        `CONSTRAINT ${q(uq.getName() ?? `${t.name}_${uq.columns.map((c) => c.name).join("_")}_unique`)} UNIQUE${uq.nullsNotDistinct ? " NULLS NOT DISTINCT" : ""} (${uq.columns.map((c) => q(c.name)).join(", ")})`,
      );
    for (const ck of t.checks) parts.push(`CONSTRAINT ${q(ck.name)} CHECK (${render(ck.value)})`);
    tables.push(`CREATE TABLE ${q(t.name)} (\n  ${parts.join(",\n  ")}\n)`);

    for (const fk of t.foreignKeys) {
      const r = fk.reference();
      const target = getTableConfig(r.foreignTable).name;
      later.push(
        `ALTER TABLE ${q(t.name)} ADD CONSTRAINT ${q(fk.getName())} FOREIGN KEY (${r.columns.map((c) => q(c.name)).join(", ")}) REFERENCES ${q(target)} (${r.foreignColumns.map((c) => q(c.name)).join(", ")}) ON DELETE ${fk.onDelete ?? "no action"} ON UPDATE ${fk.onUpdate ?? "no action"}`,
      );
    }
    for (const idx of t.indexes) {
      const c = idx.config;
      const cols = c.columns.map((col) => {
        // As written, as drizzle-kit's migrations have it: an expression with an operator class
        // (`(' ' || search || ' ') gin_trgm_ops`) has its own parentheses; a function call needs none.
        if (is(col, SQL)) return render(col);
        const ic = col as IndexedColumn;
        const o = ic.indexConfig;
        const ordered = !c.method || c.method === "btree"; // gin and gist take no order
        return [
          q(ic.name as string),
          o?.opClass,
          ordered && o?.order === "desc" ? "DESC" : "",
          ordered && o?.nulls ? `NULLS ${o.nulls.toUpperCase()}` : "",
        ]
          .filter(Boolean)
          .join(" ");
      });
      const name =
        c.name ??
        `${t.name}_${c.columns.map((col) => (is(col, SQL) ? "expr" : (col as IndexedColumn).name)).join("_")}_index`;
      if (c.with && Object.keys(c.with).length) throw new Error(`index ${name}: WITH options are not supported`);
      later.push(
        `CREATE ${c.unique ? "UNIQUE " : ""}INDEX ${q(name)} ON ${c.only ? "ONLY " : ""}${q(t.name)} USING ${c.method ?? "btree"} (${cols.join(", ")})${c.where ? ` WHERE ${render(c.where)}` : ""}`,
      );
    }
  }
  return [...enums, ...tables, ...later];
}
