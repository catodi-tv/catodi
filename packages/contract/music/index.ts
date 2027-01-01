// Catodi Music's HTTP contract (`@catodi/contract/music`), one file per wave 7 package so they never edit the same
// file. servers/music mounts these next to the core routes (`@catodi/contract`). Conventions: architecture §8.
export * as admin from "./admin.ts";
export * as cleanup from "./cleanup.ts";
export * as guest from "./guest.ts";
export * as library from "./library.ts";
export * as personal from "./personal.ts";
export * as playback from "./playback.ts";
