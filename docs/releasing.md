# Releasing

A release is a version `x.y.z` (LG takes nothing else): the Android APKs (Catodi phone, Catodi Android TV, Catodi Music),
the two LG packages, the worker for a Mac, and the server images `catodi`, `catodi-worker` and `catodi-music` (Intel/AMD
and ARM) tagged `<x.y.z>` and `latest`. It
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
commit is on `main` and has the version, tags the commit's images, publishes all files at once and moves the branch
`release` to the commit. If a job fails,
nothing is published: rerun the failed jobs, or delete the tag and push it on a fixed commit. A commit that was not the
last one of its push has no images: tag one that was.

"Run workflow" by hand on `main` is a dry run: the files are artifacts of the run, no release.

## The docs

[docs.catodi.tv](https://docs.catodi.tv) is built from the branch `release`: the docs of the newest release. The docs of
`main` are at [main.catodi-documentation.pages.dev](https://main.catodi-documentation.pages.dev), with a note at the top
that they are not released yet (`sites/docs.catodi.tv/build.sh`). So docs change with the code on `main`, and nobody
reads about something they cannot install.

A correction that is true for the released version too goes live at once when its commit is also put on `release`:
`git switch release && git cherry-pick <commit> && git push`. The next release replaces the branch.

## Signing

The APKs are signed with a key of their own, not the Google Play upload key and not a debug key. The repository's secrets
hold it: `ANDROID_SIDELOAD_KEYSTORE` (the PKCS12 keystore in base64, alias `sideload`) and `ANDROID_SIDELOAD_PASSWORD`.
Back the key up: without it no installed app can update. There is no Samsung package: a retail TV takes only one signed
with a Samsung certificate for that very TV.
