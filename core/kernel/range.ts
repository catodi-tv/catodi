// Files over HTTP by byte range: what a player, a download and a worker on another machine read.
import { type FileHandle, open, stat } from "node:fs/promises";

const CHUNK = 256 * 1024;

/**
 * Bytes `start` to `end` (inclusive) of a file, every read off the main thread. The file opens with the first read, so
 * an answer nobody reads (HEAD) opens nothing.
 */
function bytes(path: string, start: number, end: number): ReadableStream<Uint8Array> {
  let file: FileHandle | undefined;
  let at = start;
  let over = false;
  const close = async () => {
    over = true;
    const f = file;
    file = undefined;
    await f?.close();
  };
  return new ReadableStream<Uint8Array>(
    {
      async pull(c) {
        try {
          file ??= await open(path);
          if (over) return await close(); // cancelled while it opened
          const buf = new Uint8Array(Math.min(CHUNK, end - at + 1));
          const { bytesRead } = await file.read(buf, 0, buf.length, at);
          if (over) return;
          at += bytesRead;
          if (bytesRead) c.enqueue(buf.subarray(0, bytesRead));
          if (!bytesRead || at > end) {
            await close();
            c.close();
          }
        } catch (err) {
          await close().catch(() => {});
          throw err;
        }
      },
      cancel: close,
    },
    { highWaterMark: 0 },
  );
}

/** Reads a little at `start` off the main thread, so a sleeping disk has spun up before `Bun.file` reads there. */
async function wake(path: string, start: number) {
  const file = await open(path);
  await file.read(new Uint8Array(65_536), 0, 65_536, start).finally(() => file.close());
}

/**
 * One byte range (`bytes=a-b`, `bytes=a-`, `bytes=-n`) of a file; an invalid header or several ranges get the whole
 * file (RFC 9110 §14.2), a file that cannot be read 404.
 *
 * `Bun.file` opens and sends on the main thread, so a disk that took 30 s to answer froze every request of the server
 * (28 Dec 2026). `stream` reads the whole answer off the main thread, but Bun then sends it chunked, without
 * `Content-Length`: for our own worker's ffmpeg, which reads the size from `Content-Range`.
 * shortcut: players get `Bun.file` after `wake`, so a disk that stalls mid-answer still blocks; stream there too once
 * Bun keeps `Content-Length` on a streamed body.
 */
export async function rangeResponse(
  path: string,
  range: string | null | undefined,
  type: string,
  stream = false,
): Promise<Response> {
  const gone = () => new Response(null, { status: 404 });
  const size = await stat(path).then(
    (s) => s.size,
    () => null,
  );
  if (size === null) return gone();
  const head = { "Content-Type": type, "Accept-Ranges": "bytes", "Cache-Control": "private, no-store" };
  const m = /^bytes=(\d*)-(\d*)$/.exec(range ?? "");
  const ranged = !!m && !!(m[1] || m[2]) && !(m[1] && m[2] && Number(m[1]) > Number(m[2]));
  // "bytes=-N" is the last N bytes.
  const start = !ranged ? 0 : m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = ranged && m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (ranged && start >= size)
    return new Response(null, { status: 416, headers: { ...head, "Content-Range": `bytes */${size}` } });
  if (size && !stream)
    try {
      await wake(path, start);
    } catch {
      return gone();
    }
  return new Response(!size ? null : stream ? bytes(path, start, end) : Bun.file(path).slice(start, end + 1), {
    status: ranged ? 206 : 200,
    headers: {
      ...head,
      ...(ranged ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {}),
      "Content-Length": String(end - start + 1),
    },
  });
}
