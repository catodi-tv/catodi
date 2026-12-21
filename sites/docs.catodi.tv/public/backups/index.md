# Backups and restore

Catodi backs itself up every night. You only copy the backups somewhere safe.

## What runs by itself

Every night the server writes two files into /data/backups: the household data (people, settings, libraries, what everyone watched, lists) and a copy of the database. The newest seven of each stay. Admin → Backups lists them and has Back up now; there you can also choose a weekly backup and how many to keep.

The household data leaves out titles, posters and details: a scan finds them again. The copy of the database is complete.

## Keep a copy elsewhere

The backups live in the data volume, on the same disk as the database. In the folder with compose.yaml, save them to one file and keep it on another machine:

```
docker compose exec -T catodi tar -C /data -cf - backups tokenbox.key share.key > catodi-backup.tar
```

The two key files open the passwords, tokens and two-step codes in the backup, so keep this file private.

## Restore

Admin → Backups shows the commands for each file under Restore. They stop the server, put the backup in place of the current data and start the server again:

```
docker compose stop catodi
docker compose run --rm catodi bun cli.js restore /data/backups/catodi-20261221-030000.dump
docker compose up -d catodi
```

Take the .dump file: it is the whole database. The .json file holds only the household data; titles come back with the next scan and everyone signs in again.

A restore that fails changes nothing. What a restore replaced stays in the database as catodi_before_restore until the next one.

## Move to another machine

Put compose.yaml and catodi-backup.tar in a folder there. Before the first start, unpack the backup, then restore the newest .dump in it:

```
docker compose run --rm -T catodi tar -C /data -xf - < catodi-backup.tar
docker compose run --rm catodi ls /data/backups
docker compose run --rm catodi bun cli.js restore /data/backups/catodi-20261221-030000.dump
docker compose up -d
```

## Catodi Music

The same, with its own compose file and service name: `docker compose -f compose.music.yaml` and `catodi-music`.
