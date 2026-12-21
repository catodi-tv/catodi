# Guest player

`video.guest` (needs `core.share`, `video.playback`, `video.catalog`). **Builder: W4.5.** The whole behaviour is in
[core/share/spec.md](../../../core/share/spec.md) ("Guest links", "Guest page"); contract
`packages/contract/video/guest.ts`. This module only mounts the guest calls, checks the link through the share
handle on each one, and starts guest sessions through `video.playback`.

The hook it gives core.share (`useTarget`: a link names an item and a copy): a copy as a caller (their viewer, with the profile's kids limit) or as a person
ID (grown-up, their libraries; the sharer on every guest call) may play it, with at least one file present. Tests:
`guest.test.ts`.
