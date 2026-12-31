# Transcoding with a GPU

The worker converts films that a screen cannot play as they are. Without a GPU it uses the CPU; with one it is much faster.

## Intel

In compose.yaml, uncomment the devices and group_add lines under catodi-worker. Put in your host's render group id:

```
getent group render
```

```
devices:
  - /dev/dri/renderD128:/dev/dri/renderD128
group_add:
  - "989"
```

AMD GPUs are not supported yet: the worker then uses the CPU. Map the render node under its own name: never map renderD129 as renderD128.

## NVIDIA

Install the NVIDIA Container Toolkit on the host, then uncomment the deploy block under catodi-worker:

```
deploy:
  resources:
    reservations:
      devices:
        - driver: nvidia
          count: 1
          capabilities: [gpu, video]
```

## Apply it

```
docker compose up -d
```

One worker per GPU. Without a GPU, a film that must be converted plays in 1080p at most, and one that exists only as Dolby Vision profile 5 plays only on screens that show it.

## Mac with an M chip

Docker on a Mac cannot reach the video chip, so the worker for the Mac runs without Docker. It can help a server on any machine at home: the films come from the server over the network, and it starts converting before a film has fully arrived.

Install [Homebrew](https://brew.sh/), then run this in Terminal on the Mac, with your server's address:

```
curl -fsSL https://docs.catodi.tv/mac-worker.sh | bash -s -- http://192.168.1.20:7787
```

It installs ffmpeg, MoltenVK (for Dolby Vision) and the worker, asks for your Mac password once, and shows a code. If macOS asks whether the worker may find devices on your network, click Allow; without that it cannot reach your server. In Catodi, open Admin → Workers and approve that code. From then on the worker starts with the Mac; keep the Mac from going to sleep.

To update it, after each update of the server:

```
curl -fsSL https://docs.catodi.tv/mac-worker.sh | bash
```

It asks for your Mac password only when the way the worker starts has changed.

To remove it:

```
sudo launchctl bootout system/tv.catodi.worker
sudo rm -r /Library/LaunchDaemons/tv.catodi.worker.plist /usr/local/catodi /Users/Shared/catodi-worker
```

## Server and worker on the same Mac

Use http://127.0.0.1:7787 as the address. Then switch off the worker in Docker, which would take half the work and do it slowly: add this line under catodi-worker in compose.yaml and run `docker compose up -d`.

```
scale: 0
```
