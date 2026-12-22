// Files over HTTP by byte range: what a player, a download and a worker on another machine read.

/** One byte range (`bytes=a-b`, `bytes=a-`, `bytes=-n`) of a file; several ranges are answered with the whole file. */
export function rangeResponse(path: string, range: string | null | undefined, type: string): Response {
  const file = Bun.file(path);
  const size = file.size;
  const head = { "Content-Type": type, "Accept-Ranges": "bytes", "Cache-Control": "private, no-store" };
  const m = range?.match(/^bytes=(\d*)-(\d*)$/);
  if (!m || (m[1] === "" && m[2] === ""))
    return new Response(file, { headers: { ...head, "Content-Length": String(size) } });
  let start: number;
  let end: number;
  if (m[1] === "") {
    start = Math.max(0, size - Number(m[2]));
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start >= size || start > end)
    return new Response(null, { status: 416, headers: { ...head, "Content-Range": `bytes */${size}` } });
  return new Response(file.slice(start, end + 1), {
    status: 206,
    headers: { ...head, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(end - start + 1) },
  });
}
