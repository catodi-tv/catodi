# Install Catodi Music

Catodi Music is its own server with its own compose file and its own sign-in. It runs alone or next to Catodi on the same machine.

### Public beta

Catodi is young and things still change between versions. Backups run every night; [keep a copy elsewhere](https://docs.catodi.tv/backups/index.md). Something broken? [Tell us on GitHub](https://github.com/catodi-tv/catodi/issues).

## 1. Get the compose file

Save it in a folder of its own.

[Download compose.music.yaml](https://docs.catodi.tv/compose.music.yaml)

## 2. Add your music

Under the catodi-music service's volumes, uncomment the music line and put in your folder. Catodi Music never changes a file in it. It reads your files as user 1000. If it finds nothing in a folder, give that user read access to it.

```
volumes:
  - data:/data
  - /srv/music:/media/music:ro
```

## 3. Start it

```
docker compose -f compose.music.yaml up -d
```

## 4. Open it

Open the machine's address on port 8097, for example 192.168.1.20:8097. The setup code is in the log, as for Catodi:

```
docker compose -f compose.music.yaml logs catodi-music
```

## 5. Get the apps

Every browser at home works right away. The phone and tablet apps are still in testing; [Get the apps](https://docs.catodi.tv/apps/index.md) has a direct download for Android.

### Accounts are separate

People sign in to Catodi Music on their own. Invites and backups are under Admin in Catodi Music, agent tokens under Settings → AI agents. Settings opens from your picture at the top right.
