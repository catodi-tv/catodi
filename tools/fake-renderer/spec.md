# Fake renderer

`@catodi/fake-renderer`: a fake DLNA/UPnP renderer for tests and local runs (`startFakeRenderer`, `startEventSink`),
never a real device. Profiles `generic`, `sonos` and `lg` behave like the measured devices (see the head
of `index.ts`). Time is real; tests pass short tracks (the DIDL duration, whole seconds). Alone:
`bun tools/fake-renderer/index.ts [--profile sonos|lg|generic] [--port 4150] [--host 127.0.0.1] [--track-ms 30000]`.
Used by `packages/upnp` and `products/music/rooms/cast.test.ts`. `lostWhilePaused(uri)`: such a stream is lost while
paused and Play starts the next URI, as the real Sonos Move does with a transcode (5 Dec 2026).

## SSDP and the emulated speaker lab (W14.7)

`ssdp.ts` makes a fake renderer discoverable the standard way: it answers `M-SEARCH` for `upnp:rootdevice`, the
MediaRenderer type, its own `uuid:` and `ssdp:all`, and sends NOTIFY alive/byebye on the multicast group (`multicast:
true`; otherwise it answers direct searches only, which is what `ssdp.test.ts` uses over loopback). `lab.ts` is what runs
on the lab's network (`serve`, `discover`, `drive`); `lab.sh up|discover|drive|status|down` starts three speakers
(generic, sonos-like, lg-like) in containers `catodi-w14-7-*` on their own docker network `catodi-w14-7-lab`, nothing
published to the host or the LAN, and a probe container that searches and plays. `bun run lab:test` runs it for real
(needs docker); without `CATODI_LAB=1` the test is skipped. Standard UPnP AV only, never a real speaker.
