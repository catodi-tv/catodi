# Watch away from home

Catodi works at home right away. To watch from elsewhere, use a VPN or your own domain.

## The simple way: a VPN

A VPN connects your phone or laptop to your home network. Many routers have one built in: look for WireGuard in the router's settings. With the VPN on, open Catodi at the same address as at home.

Catodi needs no change, and strangers can't reach it.

## With your own domain

This also works where you can't install a VPN, for example on a TV in a holiday flat. Your sign-in page is then on the internet, so everyone needs a good password.

You need a domain that points to your home, and a reverse proxy that adds HTTPS. This example uses [Caddy](https://caddyserver.com/docs/install), which gets its certificate by itself. In your router, forward ports 80 and 443 to the computer that runs Caddy. Don't forward port 7787.

## 1. Set up Caddy

Put this in its Caddyfile, with your domain and the address of the computer that runs Catodi. Then reload Caddy.

```
media.example.org {
	reverse_proxy 192.168.1.20:7787
}
```

## 2. Tell Catodi its address

In compose.yaml, under the catodi service:

```
environment:
  CATODI_PUBLIC_URL: https://media.example.org
```

Then run `docker compose up -d`. Without it, a browser on your domain can sign in, but Catodi refuses every change. Invite links use this address too.

## 3. Tell Catodi about the proxy

In Admin → Sign-in → Proxy addresses, add the IP address of the computer that runs Caddy, for example 192.168.1.20. Without it, Catodi sees everyone as one visitor, and they share one sign-in limit.

If Caddy runs in a container, give it `network_mode: host`, so it has the computer's address.

### Catodi Music

The same, with a name of its own and port 8097. Its admin pages can't set the proxy address yet: ask your [AI assistant](https://docs.catodi.tv/mcp/index.md) to set `auth.proxyTrusted`.
