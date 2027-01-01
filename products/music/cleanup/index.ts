// music.cleanup (spec.md): the routes that move music files to the trash and back, and the MCP tools `library_files`
// and `trash`.
import { auditModule } from "@catodi/audit";
import { cleanup as routes } from "@catodi/contract/music";
import { filesModule } from "@catodi/files";
import { idPattern } from "@catodi/ids";
import { jobsModule } from "@catodi/jobs";
import { defineModule, kernelErrors, Problem } from "@catodi/kernel";
import { dbModule } from "@catodi/kernel/db";
import { eventsModule } from "@catodi/kernel/events";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { z } from "zod";
import { discoverModule } from "../discover/index.ts";
import { playlistsModule } from "../playlists/index.ts";
import { queueModule } from "../queue/index.ts";
import { roomsModule } from "../rooms/index.ts";
import { PLACE } from "../scan/index.ts";
import { tasteModule } from "../taste/index.ts";
import { CHANGE, type Change, type Cleanup, cleanupErrors, createCleanup, type FilePlan } from "./cleanup.ts";
import { followers, refreshCovers } from "./keep.ts";

export * from "./cleanup.ts";

let core: Cleanup | undefined;
const started = () => {
  if (!core) throw new Error("music.cleanup has not started");
  return core;
};

const Shape = routes.FileChange.shape;
const Input = z.object({
  action: z
    .enum(["trash", "status", "cancel"])
    .describe(
      "trash: a track, an album, a file or duplicates into the trash (dryRun lists every file). status: the last changes, or one with job. cancel: stop one.",
    ),
  track: Shape.track.describe("One track (music_search finds it)."),
  album: Shape.album.describe("An album with all its files."),
  file: Shape.file.describe("One file (duplicates and music_health give the IDs)."),
  duplicates: Shape.duplicates.describe(
    "The ID of one group from duplicates, or all: every group of the same recording; groups that differ stay.",
  ),
  keep: Shape.keep.describe(
    "With duplicates: files that stay instead of Catodi's choice. A group that differs needs it: ask the person which one stays.",
  ),
  job: z.string().regex(idPattern("jb")).optional().describe("status, cancel: the change's id."),
  cursor: z.string().optional().describe("dryRun: the next page of files."),
});
type Input = z.infer<typeof Input>;

const TrashInput = z.object({
  action: z
    .enum(["list", "restore", "purge"])
    .describe(
      "list: by album, the next purge first, with its files. restore: put a file or all of an album back. purge: delete for good now, which a person approves by link.",
    ),
  album: Shape.album,
  file: Shape.file,
  cursor: z.string().optional(),
  limit: z.int().min(1).max(200).default(50),
});
type TrashInput = z.infer<typeof TrashInput>;

const need = <T>(v: T | undefined, field: string): T => {
  if (v === undefined) throw new Problem(kernelErrors.invalidInput, { field });
  return v;
};
/** Exactly one thing it is about; a track and duplicates are in the library, so neither comes from the trash. */
function changeOf(c: Change): Change {
  const { action, file, track, album, duplicates, keep } = c;
  if (action !== "trash" && (track || duplicates))
    throw new Problem(kernelErrors.invalidInput, { field: track ? "track" : "duplicates" });
  if ([file, track, album, duplicates].filter(Boolean).length !== 1)
    throw new Problem(kernelErrors.invalidInput, {
      field: action === "trash" ? "track, album, file or duplicates" : "album or file",
    });
  if (keep && !duplicates) throw new Problem(kernelErrors.invalidInput, { field: "keep" });
  return { action, file, track, album, duplicates, keep };
}
const gb = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.ceil(bytes / 1e6)} MB`);
/** What the person reads before they agree. */
function summary(c: Change, p: FilePlan): string {
  const what = `${p.files} file${p.files === 1 ? "" : "s"} (${gb(p.bytes)})`;
  const first = p.items.find((i) => !i.code);
  const left = Object.values(p.left).reduce((a, b) => a + b, 0);
  return [
    {
      trash: `Move ${what} to the trash, where they can be restored for 30 days.`,
      restore: `Put ${what} back from the trash.`,
      purge: `Delete ${what} for good, at once; nothing can bring them back.`,
    }[c.action],
    first && `First: "${first.path}"${first.stays ? `; "${first.stays}" stays` : ""}.`,
    p.items.some((i) => i.stays) &&
      "Playlist entries, likes, ratings, plays and queues go over to the file that stays; a restore does not take them back.",
    p.problems && `${p.problems} stay as they are because something is in the way.`,
    left && `${left} groups stay out of it because their files differ.`,
  ]
    .filter(Boolean)
    .join(" ");
}
/** The plan a change is confirmed with; refused at once when nothing of it can be done. */
async function confirm(c: Change, tier: 1 | 2, cursor?: string) {
  const p = await started().plan(c, { limit: 50, cursor });
  if (!p.files) throw started().reason(p.code);
  return { tier, summary: summary(c, p), preview: p, plan: p.id };
}

export const cleanupModule = defineModule<OpenAPIHono, Cleanup>({
  id: "music.cleanup",
  needs: [
    "core.db",
    "core.events",
    "core.audit",
    "core.jobs",
    "core.files",
    "music.scan",
    "music.queue",
    "music.rooms",
    "music.playlists",
    "music.taste",
    "music.discover",
  ],
  errors: Object.values(cleanupErrors),
  // A restart costs an attempt; a file that fails is no failed attempt.
  jobs: { [CHANGE]: { run: (payload, ctx) => started().run(payload, ctx), maxAttempts: 20, leaseMs: 15_000 } },
  start: (ctx) => {
    const db = ctx.need(dbModule);
    const files = ctx.need(filesModule);
    const jobs = ctx.need(jobsModule);
    const queue = ctx.need(queueModule);
    const rooms = ctx.need(roomsModule);
    const c = createCleanup({
      db,
      files,
      jobs,
      events: ctx.need(eventsModule),
      audit: ctx.need(auditModule),
      playing: async () => [...(await queue.active()), ...rooms.casts()].flatMap((x) => (x.trackId ? [x.trackId] : [])),
      follow: followers([queue, ctx.need(playlistsModule), ctx.need(tasteModule), ctx.need(discoverModule).accounts]),
      settle: async (albums, libraries) => {
        await refreshCovers(db, albums);
        // The placer gives a restored file without a track one, sweeps what is empty and imports the playlist files.
        for (const libraryId of libraries) await jobs.enqueue(PLACE, { libraryId }, { dedupeKey: libraryId });
      },
      mediaRoot: ctx.env.CATODI_MEDIA ?? "/media",
      log: ctx.log,
    });
    files.guard(c.inUse);
    core = c;
    return c;
  },
  routes: (app, ctx) => {
    const gate = (req: Request) => ctx.need(auditModule).admin(req);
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
    app.openapi(routes.listTrash, async (c) => {
      await gate(c.req.raw);
      return c.json(await started().trash(c.req.valid("query")), 200);
    });
  },
  mcpTools: [
    {
      name: "library_files",
      description:
        "Clean up the music library's files, only when the person asks: move a track, an album, a file or duplicates into the trash for 30 days. Of duplicates one file stays and takes over playlist entries, likes, ratings, plays and queues. No file is ever overwritten or changed, and a song that is playing is refused. Start with dryRun: the preview lists each file, the one that stays for it, and what is in the way.",
      scope: "admin.write",
      input: Input,
      covers: ["planFileChange", "startFileChange", "listFileChanges", "cancelFileChange"],
      tier: async ({ job: _, cursor, action, ...rest }: Input) =>
        action === "trash" ? confirm(changeOf({ action, ...rest }), 1, cursor) : null,
      run: async ({ job, cursor: _, action, ...rest }: Input, tctx) => {
        if (action === "status") return job ? started().state(job) : { items: await started().list() };
        if (action === "cancel") return started().cancel(need(job, "job"));
        return started().start(changeOf({ action, ...rest }), tctx.agent, tctx.plan);
      },
    },
    {
      name: "trash",
      description:
        "The trash: deleted music files wait 30 days in their library's .catodi-trash folder. list them by album, restore a file or all of an album (back where it was, as its own track), or purge: delete for good now, which a person has to approve by link.",
      scope: "admin.write",
      input: TrashInput,
      covers: ["listTrash"],
      tier: async ({ action, album, file }: TrashInput) =>
        action === "list" ? null : confirm(changeOf({ action, album, file }), action === "purge" ? 2 : 1),
      run: async ({ action, album, file, ...page }: TrashInput, tctx) =>
        action === "list"
          ? started().trash(page)
          : started().start(changeOf({ action, album, file }), tctx.agent, tctx.plan),
    },
  ],
});
