// Where the outbox (outbox-core.ts) is kept in the apps: one JSON file per key in the documents folder, read and
// written synchronously (the box is small, written once per listen or heart), temp file then move, so a kill
// mid-write loses nothing (fileStore). The web build is outbox-store.web.ts.
import { fileStore } from "@catodi/account";
import type { Store } from "./outbox-core.ts";

const files = fileStore((name) => {
  const fs = require("expo-file-system") as typeof import("expo-file-system");
  return new fs.File(fs.Paths.document, name);
});
export const outboxStore: Store = { getItem: files.get, setItem: files.set };
