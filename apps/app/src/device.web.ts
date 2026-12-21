// Downloads in the web build: the origin private file system (OPFS), filled piece by piece with `fetch` ranges and
// `If-Range`, so a closed tab or a lost connection resumes where it stopped and a changed file starts over. Played
// from a `File` URL. The key-value store is localStorage. The native twin is src/device.ts.
import { nextRange, rangeOutcome } from "./offline.ts";

async function folder(dl: string): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  const all = await root.getDirectoryHandle("downloads", { create: true });
  return all.getDirectoryHandle(dl, { create: true });
}
const handle = async (dl: string, name: string) => (await folder(dl)).getFileHandle(name, { create: true });

export const device = {
  /** A tab downloads only while it is open. */
  background: false,
  kv: {
    get: async (key: string) => globalThis.localStorage?.getItem(key) ?? null,
    set: async (key: string, value: string) => globalThis.localStorage?.setItem(key, value),
  },
  async fetchFile(
    dl: string,
    name: string,
    url: string,
    o: { total: number; etag: string; onProgress(have: number): void; signal?: AbortSignal },
  ): Promise<number> {
    // Asked once: the browser may then keep the files when the disk runs low.
    await navigator.storage.persist?.().catch(() => false);
    const h = await handle(dl, name);
    let have = (await h.getFile()).size;
    while (have < o.total) {
      const res = await fetch(url, {
        headers: { range: nextRange(have, o.total), "if-range": o.etag },
        signal: o.signal,
      });
      const what = rangeOutcome(res.status, have, o.total);
      if (what === "done") break;
      if (what === "error") throw new Error(`download.http-${res.status}`);
      const w = await h.createWritable({ keepExistingData: what === "append" });
      if (what === "append") await w.seek(have);
      await w.write(await res.arrayBuffer());
      await w.close();
      have = (await h.getFile()).size;
      o.onProgress(have);
    }
    return have;
  },
  async writeText(dl: string, name: string, text: string) {
    const w = await (await handle(dl, name)).createWritable();
    await w.write(text);
    await w.close();
  },
  async readText(dl: string, name: string): Promise<string | null> {
    try {
      return await (await (await folder(dl)).getFileHandle(name)).getFile().then((f) => f.text());
    } catch {
      return null;
    }
  },
  async fileUrl(dl: string, name: string): Promise<string | null> {
    try {
      return URL.createObjectURL(await (await (await folder(dl)).getFileHandle(name)).getFile());
    } catch {
      return null;
    }
  },
  async remove(dl: string) {
    const root = await navigator.storage.getDirectory();
    const all = await root.getDirectoryHandle("downloads", { create: true });
    await all.removeEntry(dl, { recursive: true }).catch(() => {});
  },
};
