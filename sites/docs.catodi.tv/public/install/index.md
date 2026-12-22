# Install Catodi

You need a computer or NAS with a 64-bit processor (Intel, AMD or ARM), or a Mac with an M chip. It needs Docker and must be able to read your films. [What it runs on](https://docs.catodi.tv/compatibility/index.md) has the details. One compose file starts the server, its transcoding worker and the database.

### Public beta

Catodi is young and things still change between versions. Backups run every night; [keep a copy elsewhere](https://docs.catodi.tv/backups/index.md). Something broken? [Tell us on GitHub](https://github.com/catodi-tv/catodi/issues).

## 1. Get the compose file

Save it in a folder of its own. It needs no .env file.

[Download compose.yaml](https://docs.catodi.tv/compose.yaml)

## 2. Add your media

Under the catodi service's volumes, mount each media folder read-only below /media. The worker gets the same folders by itself. Catodi never changes your files.

```
volumes:
  - data:/data
  - cache:/cache
  - /srv/films:/media/films:ro
  - /srv/series:/media/series:ro
```

The file already holds a commented-out media line: remove its # and put in your own path. One folder with everything in it works too (`/srv/media:/media:ro`).

Catodi reads your files as user 1000. If it finds nothing in a folder, give that user read access to it.

## 3. Start it

In the folder with compose.yaml.

```
docker compose up -d
```

## 4. Open it

From any browser at home, open the machine's address on port 7787, for example 192.168.1.20:7787. First run asks for the one-time setup code the server writes into its log.

```
docker compose logs catodi
```

Look for the line `Set up Catodi: …/setup#code=…` and type its code of eight characters. It sits inside a longer line. [First run](https://docs.catodi.tv/first-run/index.md) takes it from there.

## 5. Get the apps

Every browser at home works right away. The apps for phones, tablets and TVs are still in testing and not in the stores yet; [Get the apps](https://docs.catodi.tv/apps/index.md) has direct downloads for Android and LG TVs. In an app, type the server's address or open an [invite link](https://docs.catodi.tv/invites/index.md).

### Port 7787 already taken?

Publish "17787:7787" instead. The apps try 7787, then 17787, when someone types the address without a port. Any other port works too; people then type it with the address (myserver:9000).
