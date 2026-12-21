// The household bundle (spec.md, architecture §17, D11): the household's own rows as JSON, so family data survives
// "export, reset, import" before v1. Titles, files and art are left out: a rescan rebuilds them, and the `id_key`
// table in the bundle brings every catalogue ID back unchanged. Secrets are left out and listed in the report.
import { createHash, randomBytes } from "node:crypto";
import type { Sql } from "@catodi/kernel/db";
import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import type { TransactionSql } from "postgres";

export const FORMAT = "catodi-household";

type Rule = {
  table: string;
  /** Columns left out of the bundle: secrets. */
  omit?: string[];
  /** SQL filter on the table's own columns. */
  where?: string;
  /** Rows whose foreign keys point at rows the bundle does not hold wait in `bundle_parked` (spec.md). */
  park?: boolean;
  /** The bundle wins over a row the fresh database already holds (the boot writes `server.id`): the key column. */
  upsert?: string;
  /** Left out of the shape: a bundle without the table imports as if it had no rows (architecture §17). */
  optional?: boolean;
};

const MANUAL = "SELECT id FROM collection WHERE source = 'manual'";

/** What the bundle holds, parents first. A table this server does not have is skipped. */
export const RULES: Rule[] = [
  { table: "person" },
  { table: "identity" },
  { table: "role_grant" },
  { table: "profile" },
  { table: "setting", upsert: "key" },
  { table: "library" },
  { table: "library_path" },
  { table: "id_key" },
  { table: "duplicate_decision" },
  // The API key and the webhook secret stay behind; an imported target comes back off, with a new webhook secret.
  { table: "request_target", omit: ["secret", "hook_secret"] },
  { table: "request" },
  { table: "play_state" },
  { table: "play_event" },
  { table: "track_memory" },
  { table: "version_pick" },
  // The Home row order per profile and the skip and autoplay choices per person (no foreign key: nothing waits).
  { table: "home_rows" },
  { table: "playback_setting" },
  { table: "list" },
  { table: "list_entry" },
  // TMDB collections come back with the enrich; only the household's own ones, with their names, travel.
  { table: "collection", where: "source = 'manual'" },
  { table: "text_i18n", where: `owner IN (${MANUAL})` },
  { table: "collection_entry", where: `collection_id IN (${MANUAL})`, park: true },
  // Catodi Music (products/music/admin/spec.md): favourites, ratings and dislikes, followed artists, playlists, the
  // play history, per profile. Tracks come back with the rescan under their `id_key` IDs; these rows name them without
  // a foreign key, so nothing waits.
  { table: "music_taste" },
  { table: "music_follow" },
  { table: "music_playlist" },
  { table: "music_playlist_item" },
  // `seq` is this server's arrival order (the scrobbler's cursor): imported listens take new ones.
  { table: "music_play", omit: ["seq"] },
  // The user-state merge's ledger (merge-spec.md), so a merge run again after export, reset, import stays a no-op.
  { table: "state_merge", optional: true },
];

export type Bundle = {
  format: typeof FORMAT;
  /** The hash of the tables and columns below; the importer reads only its own shape (architecture §17). */
  shape: string;
  exportedAt: string;
  /** What stayed behind, so the import report can say who has to do what again. */
  left: { totp: number; targetSecrets: number; secretSettings: string[] };
  tables: Record<string, Record<string, unknown>[]>;
};

export type Report = {
  dryRun: boolean;
  /** Rows per table in the bundle. */
  counts: Record<string, number>;
  people: { name: string; email: string | null; signIn: string[] }[];
  /** People with no way to sign in: they need an invite (proxy and OIDC people sign in as before). */
  needInvite: string[];
  left: Bundle["left"];
  /** `id_key` rows whose key this database already gives another ID (a scan ran before the import). */
  idConflicts: number;
  /** Rows that wait for their parent after the import (manual collection entries until the rescan). */
  parked: number;
  /** Set when a real import would refuse. */
  blocked: string | null;
};

export class BundleError extends Error {
  constructor(
    message: string,
    /** A stable problem code for callers; `missing-column` names the table and column in the message. */
    readonly code = "bundle",
  ) {
    super(message);
  }
}

/** Only what `importBundle` needs from core/tokenbox. */
export type Sealer = { seal(plain: string, boundTo: string): string };

const q = (name: string) => `"${name.replaceAll('"', '""')}"`;

type Plan = Rule & {
  cols: string[];
  fks: { cols: string[]; table: string; foreign: string[] }[];
};

/** The rules this schema has, with each table's columns (generated ones left out) and foreign keys. */
function plan(schema: Record<string, unknown>): Plan[] {
  const tables = new Map<string, ReturnType<typeof getTableConfig>>();
  for (const v of Object.values(schema))
    if (is(v, PgTable)) {
      const t = getTableConfig(v);
      tables.set(t.name, t);
    }
  return RULES.flatMap((r) => {
    const t = tables.get(r.table);
    if (!t) return [];
    const cols = t.columns.filter((c) => !c.generated && !r.omit?.includes(c.name)).map((c) => c.name);
    const fks = t.foreignKeys.map((fk) => {
      const ref = fk.reference();
      return {
        cols: ref.columns.map((c) => c.name),
        table: getTableConfig(ref.foreignTable).name,
        foreign: ref.foreignColumns.map((c) => c.name),
      };
    });
    return [{ ...r, cols, fks }];
  });
}

/** Changes when a bundled table gains, loses or retypes a column: then a bundle of the old shape needs a converter. */
export function shapeOf(schema: Record<string, unknown>): string {
  const all = new Map<string, Record<string, string>>();
  for (const v of Object.values(schema))
    if (is(v, PgTable)) {
      const t = getTableConfig(v);
      all.set(t.name, Object.fromEntries(t.columns.map((c) => [c.name, c.getSQLType()])));
    }
  const shape = plan(schema)
    .filter((p) => !p.optional)
    .map((p) => [p.table, p.cols.map((c) => `${c}:${all.get(p.table)?.[c]}`)]);
  return createHash("sha256").update(JSON.stringify(shape)).digest("hex").slice(0, 16);
}

/** Reads the household's rows. `secretSettings`: the keys of secret settings, which stay behind. */
export async function exportBundle(
  sql: Sql,
  schema: Record<string, unknown>,
  opts: { secretSettings: readonly string[]; now?: () => number },
): Promise<Bundle> {
  const secret = new Set(opts.secretSettings);
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    const tables: Bundle["tables"] = {};
    const has = new Set<string>();
    for (const p of plan(schema)) {
      has.add(p.table);
      const cols = p.cols.map(q).join(", ");
      const [row] = await tx.unsafe<{ rows: Record<string, unknown>[] }[]>(
        `SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY ${cols}), '[]'::jsonb) AS rows
         FROM (SELECT ${cols} FROM ${q(p.table)}${p.where ? ` WHERE ${p.where}` : ""}) x`,
      );
      const rows = row?.rows ?? [];
      tables[p.table] = p.table === "setting" ? rows.filter((r) => !secret.has(String(r.key))) : rows;
    }
    const count = async (from: string, where = "true") =>
      Number((await tx.unsafe<{ n: string }[]>(`SELECT count(*) AS n FROM ${q(from)} WHERE ${where}`))[0]?.n ?? 0);
    const left = {
      totp: has.has("person") ? await count("totp", "secret IS NOT NULL") : 0,
      targetSecrets: has.has("request_target") ? await count("request_target", "secret IS NOT NULL") : 0,
      secretSettings: has.has("setting")
        ? (await tx.unsafe<{ key: string }[]>(`SELECT key FROM setting ORDER BY key`))
            .map((r) => r.key)
            .filter((k) => secret.has(k))
        : [],
    };
    return {
      format: FORMAT,
      shape: shapeOf(schema),
      exportedAt: new Date(opts.now?.() ?? Date.now()).toISOString(),
      left,
      tables,
    } satisfies Bundle;
  }) as Promise<Bundle>;
}

/** Checks that `value` is a bundle of this server's shape, or says why not. */
export function readBundle(value: unknown, schema: Record<string, unknown>): Bundle {
  const b = value as Partial<Bundle> | null;
  if (!b || typeof b !== "object" || b.format !== FORMAT || typeof b.tables !== "object" || !b.tables)
    throw new BundleError("this file is not a Catodi household bundle");
  const want = shapeOf(schema);
  if (b.shape !== want)
    throw new BundleError(
      `this bundle has another shape (${b.shape}) than this version reads (${want}): export it again with the version that wrote it, or convert it (architecture §17)`,
    );
  for (const [t, rows] of Object.entries(b.tables))
    if (!Array.isArray(rows)) throw new BundleError(`table ${t} in the bundle is not a list of rows`);
  return { left: { totp: 0, targetSecrets: 0, secretSettings: [] }, ...b } as Bundle;
}

/** The SQL condition "every foreign key of `p` that leaves the row finds its parent", on alias `r`. */
const parentsExist = (p: Plan) =>
  p.fks
    .map(
      (fk) =>
        `(${fk.cols.map((c) => `r.${q(c)} IS NULL`).join(" OR ")} OR EXISTS (SELECT 1 FROM ${q(fk.table)} f WHERE ${fk.cols
          .map((c, i) => `f.${q(fk.foreign[i] ?? c)} = r.${q(c)}`)
          .join(" AND ")}))`,
    )
    .join(" AND ") || "true";

type Tx = TransactionSql;
const DRY = new Error("dry run");

/**
 * Inserts `rows` into `p`'s table; for a parked table, rows without their parent go to `bundle_parked`. A column a row
 * leaves out (a bundle written before the column existed) is left out of the INSERT, so it gets the column's DEFAULT;
 * a NOT NULL column without one refuses the import with `missing-column`.
 */
async function place(tx: Tx, p: Plan, rows: Record<string, unknown>[]): Promise<{ parked: number }> {
  const groups = new Map<string, Record<string, unknown>[]>();
  for (const r of rows) {
    const key = p.cols.filter((c) => c in r).join(",");
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  let parked = 0;
  for (const [key, group] of groups) {
    try {
      parked += await placeCols(tx, { ...p, cols: key ? key.split(",") : [] }, group);
    } catch (e) {
      const pg = e as { code?: string; table_name?: string; column_name?: string };
      if (pg.code !== "23502") throw e;
      throw new BundleError(
        `missing-column: ${pg.table_name}.${pg.column_name} has no value in the bundle and no default in this database`,
        "missing-column",
      );
    }
  }
  return { parked };
}

async function placeCols(tx: Tx, p: Plan, rows: unknown[]): Promise<number> {
  const cols = p.cols.map(q).join(", ");
  const from = `jsonb_array_elements($1::jsonb) j(v), jsonb_populate_record(NULL::${q(p.table)}, j.v) r`;
  const data = JSON.stringify(rows);
  const ok = p.park ? parentsExist(p) : "true";
  const conflict = p.upsert
    ? `ON CONFLICT (${q(p.upsert)}) DO UPDATE SET ${p.cols.map((c) => `${q(c)} = EXCLUDED.${q(c)}`).join(", ")}`
    : "ON CONFLICT DO NOTHING";
  await tx.unsafe(
    `INSERT INTO ${q(p.table)}${cols ? ` (${cols})` : ""} SELECT ${p.cols.map((c) => `r.${q(c)}`).join(", ")} FROM ${from} WHERE ${ok} ${conflict}`,
    [data],
  );
  if (!p.park) return 0;
  // The row as the bundle wrote it, so a column it leaves out still gets its default when it goes in later.
  const parked = await tx.unsafe(
    `INSERT INTO bundle_parked (tbl, row) SELECT $2, j.v FROM ${from} WHERE NOT (${ok}) RETURNING 1`,
    [data, p.table],
  );
  return parked.length;
}

/** The webhook secret of a target is sealed bound to this (core/requests, `hookAd`). */
const hookAd = (id: string) => `request_target.hook:${id}`;

/**
 * Checks the bundle against the database and, unless `dryRun`, writes it in one transaction. A real import needs a
 * database without people (a fresh one): it never merges two households.
 */
export async function importBundle(
  sql: Sql,
  schema: Record<string, unknown>,
  bundle: Bundle,
  opts: { dryRun: boolean; tokenbox: Sealer },
): Promise<Report> {
  const plans = plan(schema);
  const t = bundle.tables;
  return sql.begin(async (tx) => {
    const kinds = new Map<string, string[]>();
    for (const i of t.identity ?? []) {
      const id = String(i.person_id);
      kinds.set(id, [...(kinds.get(id) ?? []), String(i.kind)]);
    }
    const people = (t.person ?? []).map((p) => ({
      name: String(p.name),
      email: (p.email as string | null) ?? null,
      signIn: [...new Set(kinds.get(String(p.id)) ?? [])].sort(),
    }));
    const [{ n }] = (await tx`SELECT count(*)::int AS n FROM person`) as unknown as [{ n: number }];
    const blocked = n > 0 ? `this database already has ${n} people: import only into a fresh database` : null;
    const keys = t.id_key ?? [];
    const [{ c }] = (await tx.unsafe(
      `SELECT count(*)::int AS c FROM jsonb_populate_recordset(NULL::id_key, $1::jsonb) r
       JOIN id_key k ON k.kind = r.kind AND k.key = r.key AND k.id <> r.id`,
      [JSON.stringify(keys)],
    )) as unknown as [{ c: number }];
    const report: Report = {
      dryRun: opts.dryRun,
      counts: Object.fromEntries(plans.map((p) => [p.table, t[p.table]?.length ?? 0])),
      people,
      needInvite: people.filter((p) => !p.signIn.length).map((p) => p.name),
      left: bundle.left,
      idConflicts: c,
      parked: 0,
      blocked,
    };
    const write = async (q: Tx) => {
      let parked = 0;
      for (const p of plans) {
        const rows = t[p.table] ?? [];
        if (p.table !== "request_target") parked += (await place(q, p, rows)).parked;
        else
          await place(
            q,
            { ...p, cols: [...p.cols, "hook_secret"] },
            rows.map((r) => ({
              ...r,
              enabled: false,
              hook_secret: opts.tokenbox.seal(randomBytes(32).toString("base64url"), hookAd(String(r.id))),
            })),
          );
      }
      return parked;
    };
    if (opts.dryRun) {
      // The dry run writes in a savepoint and rolls it back, so parked counts only rows whose parent neither this
      // database nor the bundle holds. Into a used database it would only collide; the real import refuses anyway.
      if (!blocked)
        await tx
          .savepoint(async (sp) => {
            report.parked = await write(sp);
            throw DRY;
          })
          .catch((e) => {
            if (e !== DRY) throw e;
          });
      return report;
    }
    if (blocked) throw new BundleError(blocked);
    report.parked = await write(tx);
    return report;
  }) as Promise<Report>;
}

/** Inserts the parked rows whose parents exist now; the rest keep waiting. Returns how many went in. */
export async function unpark(sql: Sql, schema: Record<string, unknown>): Promise<number> {
  const plans = new Map(plan(schema).map((p) => [p.table, p]));
  return sql.begin(async (tx) => {
    const groups = await tx<{ tbl: string; rows: Record<string, unknown>[] }[]>`
      SELECT tbl, jsonb_agg(row) AS rows FROM bundle_parked GROUP BY tbl`;
    let placed = 0;
    for (const g of groups) {
      const p = plans.get(g.tbl);
      if (!p) continue;
      await tx`DELETE FROM bundle_parked WHERE tbl = ${g.tbl}`;
      placed += g.rows.length - (await place(tx, p, g.rows)).parked;
    }
    return placed;
  }) as Promise<number>;
}

/** The report as lines for the CLI. */
export function reportLines(r: Report): string[] {
  const out = [r.dryRun ? "Dry run: nothing was written." : "Imported."];
  out.push(
    `People: ${r.people.length}`,
    ...r.people.map((p) => `  ${p.name}${p.email ? ` <${p.email}>` : ""}: ${p.signIn.join(", ") || "needs an invite"}`),
  );
  out.push(
    `Rows: ${Object.entries(r.counts)
      .map(([t, n]) => `${t} ${n}`)
      .join(", ")}`,
  );
  if (r.needInvite.length) out.push(`Need an invite (no way to sign in): ${r.needInvite.join(", ")}`);
  if (r.left.totp) out.push(`Two-step sign-in stays behind for ${r.left.totp} people: they turn it on again.`);
  if (r.left.targetSecrets)
    out.push(`${r.left.targetSecrets} request targets come back off: enter their API key again and turn them on.`);
  if (r.left.secretSettings.length) out.push(`Secret settings to enter again: ${r.left.secretSettings.join(", ")}`);
  if (r.idConflicts)
    out.push(
      `${r.idConflicts} catalogue keys already have another ID here (a scan ran first): reset and import first.`,
    );
  if (r.parked) out.push(`${r.parked} rows wait for their titles or tracks; they go in after the rescan.`);
  if (r.blocked) out.push(`Refused: ${r.blocked}`);
  return out;
}
