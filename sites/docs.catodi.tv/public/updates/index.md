# Updates

Pull the new images and start again. Your data stays where it is.

## Update

In the folder with compose.yaml:

```
docker compose pull
docker compose up -d
```

The server brings its database up to date by itself when it starts. If that fails, it starts nothing and the old data stays as it was.

### Before a big update

Make a backup first: Back up now in Admin → Backups. See [Backups and restore](https://docs.catodi.tv/backups/index.md).
