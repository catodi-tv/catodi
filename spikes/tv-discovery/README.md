# Spike: how tv-web finds the server without a typed address

Question (roadmap W0.8): on webOS (LG C1) and Tizen, can tv-web find a Catodi server on the LAN with no address
typed, through a platform discovery service or a subnet probe of `GET /api/v1/hello` on port 7787?

## Platform discovery (public vendor docs, checked 2026-11-24)

| Platform | Discovery API for web apps | Own IP address |
|---|---|---|
| webOS TV | None found. The Luna service list and the connection manager page name no mDNS, DNS-SD or SSDP browse. | `luna://com.palm.connectionmanager/getStatus` → `wired` / `wifi` with `state` and `ipAddress`; needs ACG `network.query` in `appinfo.json` |
| Tizen TV | None found. The Samsung Network API covers configuration and status only. | `webapis.network.getIp()`; needs `$WEBAPIS/webapis/webapis.js` in `index.html` and the privilege `http://developer.samsung.com/privilege/network.public` |

So the platforms only tell the TV its own address; finding the server is up to us.

## Design (implemented in `apps/tv-web/src/discover.ts`, tested in `discover.test.ts`)

1. **Remembered address** (localStorage, set after the last success): one request, instant on every later start.
2. **Own origin**: when the server serves tv-web over http (browser dev, or a hosted build), its origin.
3. **Subnet sweep**: the TV's own IPv4 from the platform (above), only when it is RFC 1918 private; probe the other
   253 hosts of its /24 at `http://<ip>:7787/api/v1/hello`, 32 requests in flight, 1.5 s timeout each, so at most
   about 12 s. Without an own IP: the common home subnets `192.168.1`, `192.168.0`, `192.168.178`, `10.0.0`.
4. A host counts only when it answers 200 with a string `name` and a non-empty string `id`; servers are deduplicated
   by `id` (one server on two addresses). One server connects at once; several show a picker with their names.

On webOS the Luna call goes through `PalmServiceBridge`, the object `webOSTV.js` wraps, so the app does not ship
LG's library. Both platform calls are from the docs and untested on a device.

## Needs on the server

`/api/v1/hello` and `/api/v1/health` must send `Access-Control-Allow-Origin: *`: the packaged app runs from
`file://` (origin `null`), so every call to the server is cross-origin. The server does not send it yet (W0.5);
architecture §1 already says "CORS open".

## Fallback (named)

When the sweep finds nothing (server on another subnet or VLAN, port changed, client isolation on Wi-Fi): the M1
TV sign-in screen shows a code and QR to approve from a phone that already knows the server, and a typed address as
the last resort.

## Pending on device

- The C1 (Developer Mode expired) and a Tizen TV: does the own-IP call answer, how long does the /24 sweep take on
  a real LAN, and does Chromium 79 / Tizen's engine allow 32 parallel requests to different hosts from `file://`.
