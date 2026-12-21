// Downloads on Android, Android TV and iOS: the platform's background downloader (expo-file-system's download task,
// an iOS background session) with the session as `Authorization: Bearer`, into the app's documents folder, plus a
// small key-value store in files there. The web build is src/device.web.ts (OPFS).
// A stopped download (paused, a lost connection, the app closed) keeps its part: Android goes on from there with
// `Range` and `If-Range` (a changed file comes whole); iOS starts over.
import { fileStore } from "@catodi/account";
import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";
import { authHeaders, serverBase } from "./api.ts";

const fs = () => require("expo-file-system") as typeof import("expo-file-system");
// iOS (modules/catodi-backup): films the app can download again stay out of the iCloud backup (Apple's data storage
// guidelines); the flag on the downloads folder covers what is in it. Elsewhere none: Android's backup skips large
// files by itself.
const backup = requireOptionalNativeModule<{ exclude(uri: string): void }>("CatodiBackup");
let excluded = false;
const dir = (dl: string) => {
  const d = new (fs().Directory)(fs().Paths.document, "downloads", dl);
  if (!d.exists) d.create({ intermediates: true });
  if (backup && !excluded) {
    // Once per launch, so a folder from before this build is flagged too.
    backup.exclude(new (fs().Directory)(fs().Paths.document, "downloads").uri);
    excluded = true;
  }
  return d;
};
// Temp file then move: a kill mid-write (the offline play queue, the downloads list) loses nothing.
const kv = fileStore((name) => new (fs().File)(fs().Paths.document, name));

export const device = {
  /** The background downloader keeps going while the screen is off. */
  background: true,
  kv: {
    get: async (key: string) => kv.get(key),
    set: async (key: string, value: string) => kv.set(key, value),
  },
  /**
   * Downloads `url` (a server path) into the download's folder as `name`; resolves with the bytes saved. `signal`
   * stops it (pause, cancel) and keeps what came.
   */
  async fetchFile(
    dl: string,
    name: string,
    url: string,
    o: { total: number; etag: string; onProgress(have: number): void; signal?: AbortSignal },
  ): Promise<number> {
    const { File, DownloadTask } = fs();
    const file = new File(dir(dl), name);
    const have = file.exists ? (file.size ?? 0) : 0;
    if (have === o.total) return o.total;
    const options = {
      headers: { ...authHeaders(), "If-Range": o.etag },
      onProgress: (p: { bytesWritten: number }) => o.onProgress(p.bytesWritten),
      signal: o.signal,
    };
    const from = `${serverBase()}${url}`;
    // ponytail: Android's resume data is the byte offset (expo-file-system's FileSystemDownloadTask.kt); iOS's is an
    // opaque blob only a live task has, so iOS starts over until a paused task is kept across launches.
    if (have > 0 && have < o.total && Platform.OS === "android") {
      const task = DownloadTask.fromSavable(
        { url: from, fileUri: file.uri, isDirectory: false, resumeData: String(have) },
        options,
      );
      await task.resumeAsync();
    } else {
      if (file.exists) file.delete();
      await File.createDownloadTask(from, file, options).downloadAsync();
    }
    if (o.signal?.aborted) throw new Error("download.stopped");
    return file.size ?? 0;
  },
  async writeText(dl: string, name: string, text: string) {
    new (fs().File)(dir(dl), name).write(text);
  },
  async readText(dl: string, name: string): Promise<string | null> {
    const f = new (fs().File)(dir(dl), name);
    return f.exists ? f.text() : null;
  },
  async fileUrl(dl: string, name: string): Promise<string | null> {
    const f = new (fs().File)(dir(dl), name);
    return f.exists ? f.uri : null;
  },
  async remove(dl: string) {
    const d = new (fs().Directory)(fs().Paths.document, "downloads", dl);
    if (d.exists) d.delete();
  },
};
