# Updates

Pull the new images and start again. Your data stays where it is.

The commands here are for Catodi. For Catodi Music, write `docker compose -f compose.music.yaml` instead of `docker compose`. If you use requests, add `--profile requests` before `pull` and `up`: without it, the request service is not updated.

## Update

In the folder with compose.yaml:

```
docker compose pull
docker compose up -d
```

The server brings its database up to date by itself when it starts. If that fails, it starts nothing and the old data stays as it was. After an update of Postgres it also rebuilds the indexes that need it; that start takes a few seconds longer, once.

A [worker on a Mac](https://docs.catodi.tv/gpu/index.md#mac) is updated on the Mac.

## Installed with version 1.0.0?

Your compose.yaml keeps working as it is. One change is worth making: it keeps the server's keys and backups out of the worker's reach. Once both images are updated, find these lines under catodi-worker:

```
volumes:
  - data:/data:ro
  - cache:/cache
```

Replace them with these, then run `docker compose up -d`. Leave the catodi service as it is.

```
tmpfs: [/data]
volumes:
  - cache:/cache
```

### Before a big update

Make a backup first: Back up now in Admin → Backups. See [Backups and restore](https://docs.catodi.tv/backups/index.md).
