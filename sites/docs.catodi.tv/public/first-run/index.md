# First run

Three questions and your server is ready. Whoever sets it up becomes its admin.

You need the setup code from the server's log. It sits inside a longer line: look for `setup#code=`. If you changed the port, change it in the link too.

## The setup code

A new server prints one line into its log with a code of eight characters:

```
docker compose logs catodi
```

```
Set up Catodi: http://<this server's address>:7787/setup#code=XXXXXXXX
```

Open the server in a browser and type the code, or put your machine's address in place of `<this server's address>` in the link. Once a browser has opened the server, the log also shows the full link. The code stays valid until setup is done; a restart prints a new one.

## Your name, a password, your language

Then pick the folders to use as libraries. Catodi offers the folders below /media (and one level below them) and ticks the ones it can tell apart by their names, such as films, movies or series, with or without a language.

Catodi scans the libraries right away and then every hour. A scan only reads your files. They change only when you ask: [Clean up your library](https://docs.catodi.tv/files/index.md).

## Film and series details

Titles, posters and descriptions come from TMDB, with nothing to set up. To use your own TMDB API Read Access Token instead, set it under the catodi service:

```
environment:
  CATODI_TMDB_TOKEN: your-token
```

Then run `docker compose up -d` again.

### Behind a proxy or a domain?

Set `CATODI_PUBLIC_URL` (scheme and host only, for example https://media.example.org) the same way, so the setup link and invite links name the public address. Behind a reverse proxy, also add the proxy's IP address under Admin → Sign-in → Proxy addresses: otherwise everyone behind it shares one sign-in limit.
