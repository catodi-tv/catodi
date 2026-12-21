# Releasing

A release is a version `x.y.z` (LG takes nothing else): the Android APKs (Catodi phone, Catodi Android TV, Catodi Music),
the two LG packages, and the server images `catodi`, `catodi-worker` and `catodi-music` tagged `<x.y.z>` and `latest`. It
also carries the source of the worker's GPL ffmpeg. File names never change, so
`https://github.com/catodi-tv/catodi/releases/latest/download/<name>` always gives the newest.

1. Give everything the version, then commit and push `main`:

   ```sh
   deploy/app-version.sh v1.2.3
   bun run contract
   bun install --lockfile-only
   ```

2. Wait until `tests` and `images` are green for that commit, and the
   [hardware matrix](architecture.md#release-test-matrix-principle-4) too.
3. Tag that same commit and push the tag: `git tag v1.2.3 && git push origin v1.2.3`.

`.github/workflows/release.yml` does the rest: it runs all tests on the tagged commit, builds the apps, checks that the
commit is on `main` and has the version, tags the commit's images and publishes all files at once. If a job fails,
nothing is published: rerun the failed jobs, or delete the tag and push it on a fixed commit. A commit that was not the
last one of its push has no images: tag one that was.

"Run workflow" by hand on `main` is a dry run: the files are artifacts of the run, no release.

## Signing

The APKs are signed with a key of their own, not the Google Play upload key and not a debug key. The repository's secrets
hold it: `ANDROID_SIDELOAD_KEYSTORE` (the PKCS12 keystore in base64, alias `sideload`) and `ANDROID_SIDELOAD_PASSWORD`.
Back the key up: without it no installed app can update. There is no Samsung package: a retail TV takes only one signed
with a Samsung certificate for that very TV.
