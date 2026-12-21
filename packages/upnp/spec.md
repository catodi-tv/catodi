# @catodi/upnp

Pure TypeScript UPnP/DLNA control for the phones (wave 8 app) and the tests: device descriptions and SSDP parsing,
SOAP, AVTransport (`createRenderer`: load, gapless `setNext`, play, pause, seek, watch by events or polling),
RenderingControl volume, GENA events, DIDL-Lite, device profiles (`profileFor`, `chooseStream`) and `diagnose`. No
dependencies, no native code: every function takes the `Fetch` it talks with (the fake renderer in tests, the native
module's LAN fetch on Android, plain `fetch` elsewhere); a renderer also takes the `timers` for its waits, polls and
SOAP timeouts (the globals by default; the Music app passes timers that run with the screen off). A state read's `at` is when the read began.
The shared types are in `types.ts`.

Only standard AVTransport, RenderingControl and ConnectionManager: everything a device family needs is data in
`profiles/index.ts` (quirks and capabilities), never code that asks which brand it is.

**Which device is the renderer (android-round, 29 Nov 2026).** A search reply names a UDN, and that UDN may be an
embedded device of the description it points at (a real Sonos: root `ZonePlayer` `RINCON_…`, embedded `MediaServer`
`…_MS` and `MediaRenderer` `…_MR`, each with its own ConnectionManager). `describe(location, { udn })` returns the
device of that UDN, root or embedded, with only its own services; the app keeps only replies whose ST is a
MediaRenderer device type and whose device has AVTransport (a light bridge answers every search with its own type).
`diagnose` asks for the remembered UDN the same way; a description without it is `other_device` (another device
at the old address).
Checked against a real Sonos Move's description and its NOTIFYs (discovery only, no control).
The name shown is the device's friendlyName split on " - ", without the parts the standard fields already say: the
description's host address, a piece of the root's or the device's UDN, and trailing parts that start with the
modelName (`<model> - <model> Media Renderer - <UDN>` reads `<model>`); the first part always stays (MUSIC-30).

Tests run against `tools/fake-renderer` (`@catodi/fake-renderer`), which mimics a generic renderer, a Sonos-like one
(embedded MediaRenderer, gapless) and an LG-like one (port changes at reboot, HTTPS refused with 716, slow first Play,
a stuck transition). Never a real device.
