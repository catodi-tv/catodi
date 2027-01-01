# Troubleshooting

Run the commands in the folder with compose.yaml.

## The server won't open

```
docker compose ps -a
docker compose logs catodi
```

The first command shows what runs. If catodi is not up, its log says why.

If it is up, check the address: http, the computer's IP address and port 7787, for example http://192.168.1.20:7787. Your phone must be in the same network. If another program uses the port, [pick another one](https://docs.catodi.tv/install/index.md).

## A library is empty

Check that Catodi sees your files. Use your own folder's name:

```
docker compose exec catodi ls /media/films
```

No such folder, or nothing in it? Check the media line in compose.yaml, then run `docker compose up -d`. Permission denied? Give user 1000 read access to the folder.

Then choose Admin → Libraries → Scan now.

## A film won't play

The player says why:

- Still being analysed: the film is new. Try again in a minute. If it stays, [check the worker](#worker).
- Needs the transcode worker: [check the worker](#worker).
- Could not be analysed: the file may be damaged. Admin → Health shows the reason under Unreadable files.
- Part of the file is missing: a copy or download never finished. It only plays from the beginning, up to where it breaks off. Replace the file.

For anything else, choose Report a problem in the player. The admin finds the report in Admin → Playback.

## A Blu-ray disc image (.iso)

A disc image does not play as it is. Catodi can make a normal video file from it, with every sound track and subtitle and without losing quality. Choose Admin → Health, then Unreadable files, then Repackage. The new file goes next to the image. The image stays until you choose Move the image to the trash there.

For this, Catodi must be allowed to write to the folder. If the folder's line in compose.yaml ends with `:ro`, take that off, then start it again:

```
- /srv/films:/media/films
```

```
docker compose up -d
```

User 1000 needs write access to the folder. The film also needs free space twice for a while: next to the image and in Catodi's cache. DVD images and copy-protected discs don't work.

<a id="worker"></a>

## The worker is missing

The worker prepares and converts films. Admin → Workers should list it as Working. If it says Offline, or the list is empty:

```
docker compose up -d
docker compose logs catodi-worker
```

If it stopped working after you added a [graphics card](https://docs.catodi.tv/gpu/index.md), put the # back before those lines and start it again. It then uses the processor.

## A forgotten password

An admin opens Admin → People, picks the person and chooses Make recovery link. The link signs one device in and lets the person set a new password. It works once, for 24 hours.

If email is set up on your server, the sign-in page also shows Forgot password once you have typed your name.

Are you the only admin? Make the link for yourself on a device where you are still signed in.

### Catodi Music

Use `docker compose -f compose.music.yaml`, the service name catodi-music and port 8097. It has no worker.

### Still stuck?

[Tell us on GitHub](https://github.com/catodi-tv/catodi/issues), or [write to us](https://catodi.tv/support/index.md).
