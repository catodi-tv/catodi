// video.cleanup (spec.md): the routes that rename, move, delete and restore files, and the MCP tools `library_files`
// and `trash`.
import { auditModule } from "@catodi/audit";
import { files as fRoutes, cleanup as routes } from "@catodi/contract";
import { filesModule } from "@catodi/files";
import { idPattern } from "@catodi/ids";
import { jobsModule } from "@catodi/jobs";
import { defineModule, kernelErrors, Problem } from "@catodi/kernel";
import { dbModule } from "@catodi/kernel/db";
import { eventsModule } from "@catodi/kernel/events";
import { requestsModule } from "@catodi/requests";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { z } from "zod";
import { catalogModule } from "../catalog/index.ts";
import { type Health, healthModule } from "../health/index.ts";
import { playbackModule } from "../playback/index.ts";
import { CHANGE, type Cleanup, cleanupErrors, createCleanup, type FilePlan } from "./cleanup.ts";

export * from "./cleanup.ts";

let core: (Cleanup & { files: Health["trash"] }) | undefined;
const started = () => {
  if (!core) throw new Error("video.cleanup has not started");
  return core;
};

const Change = routes.FileChange.shape;
type Change = z.infer<typeof routes.FileChange>;

const Input = z.object({
  action: z
    .enum(["look", "trash", "rename", "tidy", "move", "status", "cancel"])
    .describe(
      "look: a title's files and where they lie. trash, rename, tidy, move: change files (dryRun lists every file with its new path). status: the last changes, or one with job. cancel: stop one.",
    ),
  title: Change.title.describe("The title (search_library finds it)."),
  season: Change.season.describe("With title: only this season."),
  file: Change.file.describe("One file (look and library_health give the IDs)."),
  library: Change.library.describe("tidy: the whole library. With title: only its files there."),
  name: Change.name.describe("rename: the file's new name (its ending stays), or with title that of its folder."),
  toLibrary: Change.toLibrary.describe("move: where it goes."),
  toFolder: Change.toFolder.describe("move: a folder of that library or one below it, absolute (see libraries)."),
  keepWanted: Change.keepWanted.describe("trash: true lets the request service download it again."),
  job: z.string().regex(idPattern("jb")).optional().describe("status, cancel: the change's id."),
  cursor: z.string().optional().describe("dryRun: the next page of files."),
});
type Input = z.infer<typeof Input>;

const TrashInput = z.object({
  action: z
    .enum(["list", "restore", "purge"])
    .describe(
      "list: by title, the next purge first; with title: its files. restore: put a file or all of a title back. purge: delete for good now, which a person approves by link.",
    ),
  title: Change.title,
  season: Change.season.describe("With title: only this season."),
  library: Change.library.describe("With title: only its files from this library."),
  file: Change.file,
  cursor: z.string().optional(),
  limit: z.int().min(1).max(200).default(50),
});
type TrashInput = z.infer<typeof TrashInput>;

const need = <T>(v: T | undefined, field: string): T => {
  if (v === undefined) throw new Problem(kernelErrors.invalidInput, { field });
  return v;
};
type Asked = Omit<Change, "action"> & { action: string; job?: string; cursor?: string; limit?: number };
const changeOf = ({ job: _j, cursor: _c, limit: _l, action, ...rest }: Asked): Change => {
  if (!rest.file && !rest.title && !(rest.library && action === "tidy"))
    throw new Problem(kernelErrors.invalidInput, {
      field: action === "tidy" ? "title, file or library" : "title or file",
    });
  if (action === "rename") need(rest.name, "name");
  if (action === "move") need(rest.toLibrary, "toLibrary");
  return { action: action as Change["action"], ...rest };
};
const gb = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.ceil(bytes / 1e6)} MB`);
/** What the person reads before they agree. */
function summary(c: Change, p: FilePlan): string {
  const what = `${p.files} file${p.files === 1 ? "" : "s"} (${gb(p.bytes)})`;
  const first = p.items.find((i) => !i.code);
  const how = {
    trash: `Move ${what} to the trash, where they can be restored for 30 days`,
    rename: `Rename ${what}`,
    tidy: `Give ${what} tidy names; ${p.skipped} fit already`,
    move: `Move ${what}${p.copies ? ", copying them to another disk" : ""}`,
    restore: `Put ${what} back from the trash`,
    purge: `Delete ${what} for good, at once; nothing can bring them back`,
  }[c.action];
  return [
    `${how}.`,
    first && `First: "${first.from}"${first.to && first.to !== first.from ? ` → "${first.to}"` : ""}.`,
    (c.action === "trash" || c.action === "purge") && "Their subtitles, posters and .nfo files go along.",
    p.problems && `${p.problems} stay as they are because something is in the way.`,
    p.service === "cannot" && "The request service cannot be told and may download again what it misses.",
    c.action === "trash" && p.service === "told" && !c.keepWanted && "The request service stops looking for them.",
  ]
    .filter(Boolean)
    .join(" ");
}
/** The plan a change is confirmed with; refused at once when nothing of it can be done. */
async function confirm(c: Change, tier: 1 | 2, cursor?: string) {
  const p = await started().plan(c, { limit: 50, cursor });
  if (!p.files || p.code) {
    throw started().reason(p.code ?? p.items[0]?.code ?? null);
  }
  return { tier, summary: summary(c, p), preview: p, plan: p.id };
}

export const cleanupModule = defineModule<OpenAPIHono, Cleanup>({
  id: "video.cleanup",
  needs: [
    "core.db",
    "core.events",
    "core.audit",
    "core.jobs",
    "core.files",
    "core.requests",
    "video.catalog",
    "video.playback",
    "video.health",
  ],
  errors: Object.values(cleanupErrors),
  // A library's move takes hours and a server restart costs an attempt; a file that fails is no failed attempt.
  jobs: { [CHANGE]: { run: (payload, ctx) => started().run(payload, ctx), maxAttempts: 20, leaseMs: 15_000 } },
  start: (ctx) => {
    const files = ctx.need(filesModule);
    const playback = ctx.need(playbackModule);
    const health = ctx.need(healthModule);
    const c = createCleanup({
      db: ctx.need(dbModule),
      files,
      jobs: ctx.need(jobsModule),
      events: ctx.need(eventsModule),
      audit: ctx.need(auditModule),
      relanguage: (ids) => ctx.need(catalogModule).relanguage(ids),
      requests: ctx.need(requestsModule),
      playback,
      mediaRoot: ctx.env.CATODI_MEDIA ?? "/media",
      log: ctx.log,
    });
    files.guard(c.inUse);
    core = { ...c, files: health.trash };
    return c;
  },
  routes: (app, ctx) => {
    const gate = (req: Request) => ctx.need(auditModule).admin(req);
    app.openapi(routes.getTitleFiles, async (c) => {
      await gate(c.req.raw);
      return c.json(await started().titleFiles(c.req.valid("param").ti), 200);
    });
    app.openapi(routes.planFileChange, async (c) => {
      await gate(c.req.raw);
      const { change, ...page } = c.req.valid("json");
      return c.json(await started().plan(changeOf(change), page), 200);
    });
    app.openapi(routes.startFileChange, async (c) => {
      const by = await gate(c.req.raw);
      const { change, plan } = c.req.valid("json");
      return c.json(await started().start(changeOf(change), by, plan), 200);
    });
    app.openapi(routes.listFileChanges, async (c) => {
      await gate(c.req.raw);
      return c.json({ items: await started().list() }, 200);
    });
    app.openapi(routes.cancelFileChange, async (c) => {
      await gate(c.req.raw);
      return c.json(await started().cancel(c.req.valid("param").jb), 200);
    });
    app.openapi(routes.listTrashTitles, async (c) => {
      await gate(c.req.raw);
      return c.json(await started().trash(c.req.valid("query")), 200);
    });
    app.openapi(fRoutes.listTrash, async (c) => {
      await gate(c.req.raw);
      return c.json(await started().files(c.req.valid("query")), 200);
    });
  },
  mcpTools: [
    {
      name: "library_files",
      description:
        "Clean up the library's files, only when the person asks: delete (trash) one file, a season or a title into the trash for 30 days, rename a file or a title's folder, give a title, season or library Catodi's tidy names, or move files to another library or folder. IDs, watch state, chapters and subtitles stay with the file; nothing is ever overwritten; a file someone watches is refused. Start with look (or dryRun): the preview lists each file with its new path and what is in the way. A wrong match is fixed with title_identify first, a better copy comes with request_create.",
      scope: "admin.write",
      input: Input,
      covers: ["getTitleFiles", "planFileChange", "startFileChange", "listFileChanges", "cancelFileChange"],
      tier: async (input: Input) =>
        input.action === "look" || input.action === "status" || input.action === "cancel"
          ? null
          : confirm(changeOf(input), 1, input.cursor),
      run: async (input: Input, tctx) => {
        if (input.action === "look") return started().titleFiles(need(input.title, "title"));
        if (input.action === "status")
          return input.job ? started().state(input.job) : { items: await started().list() };
        if (input.action === "cancel") return started().cancel(need(input.job, "job"));
        return started().start(changeOf(input), tctx.agent, tctx.plan);
      },
    },
    {
      name: "trash",
      description:
        "The trash: deleted files wait 30 days in their library's .catodi-trash folder. list them by title, restore a file or all of a title (back where it was, same IDs and watch state), or purge: delete for good now, which a person has to approve by link.",
      scope: "admin.write",
      input: TrashInput,
      covers: ["listTrash", "listTrashTitles"],
      tier: async (input: TrashInput) =>
        input.action === "list" ? null : confirm(changeOf(input), input.action === "purge" ? 2 : 1),
      run: async (input: TrashInput, tctx) => {
        if (input.action !== "list") return started().start(changeOf(input), tctx.agent, tctx.plan);
        return input.title ? started().files(input) : started().trash(input);
      },
    },
  ],
});
