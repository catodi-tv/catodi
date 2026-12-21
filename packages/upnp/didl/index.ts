// DIDL-Lite metadata: what the renderer shows (title, artist, album, cover) and the item id that tells us later
// which of our queue items plays.
import type { MakeDidl } from "../index";
import { attr, formatTime, tag, xmlEscape } from "../soap";

const NS =
  'xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" ' +
  'xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/" xmlns:dlna="urn:schemas-dlna-org:metadata-1-0/"';

export const didl: MakeDidl = (meta, opts) => {
  const e = xmlEscape;
  const el = (name: string, v: string | number | null) =>
    v === null || v === "" ? "" : `<${name}>${e(String(v))}</${name}>`;
  const duration = meta.durationMs ? ` duration="${formatTime(meta.durationMs)}.000"` : "";
  const art = meta.artUrl
    ? `<upnp:albumArtURI dlna:profileID="${/\.png(\?|$)/i.test(meta.artUrl) ? "PNG_LRG" : "JPEG_LRG"}">${e(meta.artUrl)}</upnp:albumArtURI>`
    : "";
  return (
    `<DIDL-Lite ${NS}><item id="${e(meta.itemId)}" parentID="-1" restricted="1">` +
    el("dc:title", meta.title) +
    el("dc:creator", meta.artist) +
    el("upnp:artist", meta.artist) +
    el("upnp:album", meta.album) +
    el("upnp:originalTrackNumber", meta.trackNumber) +
    art +
    "<upnp:class>object.item.audioItem.musicTrack</upnp:class>" +
    `<res protocolInfo="http-get:*:${e(meta.mimeType)}:${e(opts?.dlnaFlags || "*")}"${duration}>${e(meta.url)}</res>` +
    "</item></DIDL-Lite>"
  );
};

/** The item id and title of DIDL as a renderer reports it (TrackMetaData, already unescaped once). */
export function readDidl(xml: string): { itemId: string | null; title: string | null } {
  if (!xml || xml === "NOT_IMPLEMENTED") return { itemId: null, title: null };
  return { itemId: attr(xml, "item", "id"), title: tag(xml, "title") };
}
