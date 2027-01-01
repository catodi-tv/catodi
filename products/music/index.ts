// Catodi Music's product (spec.md): the modules servers/music adds to core. Each wave 7 package fills its own folders.
import type { Module } from "@catodi/kernel";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { adminModule } from "./admin/index.ts";
import { cleanupModule } from "./cleanup/index.ts";
import { discoverModule } from "./discover/index.ts";
import { enrichModule } from "./enrich/index.ts";
import { guestModule } from "./guest/index.ts";
import { libraryModule } from "./library/index.ts";
import { lyricsModule } from "./lyrics/index.ts";
import { playlistsModule } from "./playlists/index.ts";
import { podcastsModule } from "./podcasts/index.ts";
import { queueModule } from "./queue/index.ts";
import { requestsModule } from "./requests/index.ts";
import { roomsModule } from "./rooms/index.ts";
import { scanModule } from "./scan/index.ts";
import { streamModule } from "./stream/index.ts";
import { syncModule } from "./sync/index.ts";
import { tasteModule } from "./taste/index.ts";

export const MUSIC_MODULES: Module<OpenAPIHono>[] = [
  // W7.1
  libraryModule,
  scanModule,
  enrichModule,
  lyricsModule,
  // W7.2
  streamModule,
  queueModule,
  roomsModule,
  syncModule,
  // W7.3
  playlistsModule,
  tasteModule,
  discoverModule,
  podcastsModule,
  requestsModule,
  // W7.4
  adminModule,
  // MU-6: the shared queue
  guestModule,
  // Duplicates, tracks and albums into the trash
  cleanupModule,
] as Module<OpenAPIHono>[];

/** The admin page list (servers/music checks it) and the log viewer's buffer, which main.ts tees the logger into. */
export { ADMIN_GROUPS, logBuffer } from "./admin/index.ts";
export { musicDuplicatesTool } from "./library/index.ts";
// W7.3: the album catalogue and the library port the library and
// queue owners register (`taste.useSources`).
export { createMusicBrainz, type MusicRequests, musicCatalog, requestsModule } from "./requests/index.ts";
export { type MusicSources, type Play, type TrackFact, tasteModule } from "./taste/index.ts";
