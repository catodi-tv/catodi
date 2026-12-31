// Catodi's video product (spec.md): the modules servers/catodi adds to core.
import type { Module } from "@catodi/kernel";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { catalogModule } from "./catalog/index.ts";
import { cleanupModule } from "./cleanup/index.ts";
import { collectionsModule } from "./collections/index.ts";
import { discoverModule } from "./discover/index.ts";
import { downloadsModule } from "./downloads/index.ts";
import { guestModule } from "./guest/index.ts";
import { healthModule } from "./health/index.ts";
import { listsModule } from "./lists/index.ts";
import { markersModule } from "./markers/index.ts";
import { matchModule } from "./match/index.ts";
import { playbackModule } from "./playback/index.ts";
import { ratingsModule } from "./ratings/index.ts";
import { remoteModule } from "./remote/index.ts";
import { reportsModule } from "./reports/index.ts";
import { contentReportsModule } from "./reports-content/index.ts";
import { scanModule } from "./scan/index.ts";
import { screensModule } from "./screens/index.ts";
import { searchModule } from "./search/index.ts";
import { stateModule } from "./state/index.ts";

export { type Catalog, catalogModule, type Viewer } from "./catalog/index.ts";
export { type Cleanup, cleanupModule } from "./cleanup/index.ts";
export { type Collections, collectionsModule } from "./collections/index.ts";
export { discoverModule } from "./discover/index.ts";
export { type Downloads, downloadsModule } from "./downloads/index.ts";
export { type Guest, guestModule } from "./guest/index.ts";
export { type Health, healthModule } from "./health/index.ts";
export { type Lists, listsModule } from "./lists/index.ts";
export { type Markers, markersModule } from "./markers/index.ts";
export { type Match, matchModule } from "./match/index.ts";
export { type Playback, playbackModule } from "./playback/index.ts";
export { type Ratings, ratingsModule } from "./ratings/index.ts";
export { type Remote, remoteModule } from "./remote/index.ts";
export { type Reports, reportsModule } from "./reports/index.ts";
export { type ContentReports, contentReportsModule } from "./reports-content/index.ts";
export { scanModule } from "./scan/index.ts";
export { screensModule } from "./screens/index.ts";
export { type Search, searchModule } from "./search/index.ts";
export { type State, stateModule } from "./state/index.ts";

export const VIDEO_MODULES: Module<OpenAPIHono>[] = [
  catalogModule,
  matchModule,
  scanModule,
  searchModule,
  markersModule,
  stateModule,
  listsModule,
  collectionsModule,
  screensModule,
  discoverModule,
  reportsModule,
  playbackModule,
  ratingsModule,
  healthModule,
  cleanupModule,
  contentReportsModule,
  guestModule,
  downloadsModule,
  remoteModule,
] as Module<OpenAPIHono>[];
