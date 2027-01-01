# Clean up your library

An admin can rename, move and delete films and series right in Catodi. It never changes a file by itself, and it always shows what it will do first.

## Where it is

Open a film or series, then More → Manage files. There you see where its files lie, with four buttons for all of them; for a series you can pick one season. The menu next to a file does the same for that file alone.

The same More menu has Identify title, for a wrong match, and Request again, for a better copy.

## Tidy names

Gives files and folders clean names, in the language of the library:

```
Paper Lanterns (2019)/Paper Lanterns (2019) [German 1080p BluRay]-GROUP.mkv
House by the Canal (2012)/Season 01/House by the Canal - S01E02 - The Letter.mkv
```

Names that are readable already stay as they are. For a whole library, choose Admin → Libraries → Tidy names. You get the full list of old and new names before anything happens. Old names are not kept, so when in doubt Catodi leaves a name as it is.

## Move

To another library, or to another folder of the same one. Between two disks, or two lines under volumes, Catodi copies each file, checks the copy and only then removes the old one. That can take a while; it goes on when you close the page.

## Delete and restore

Deleted files wait 30 days in Admin → Trash. Until then Restore puts them back where they were. Subtitles, posters and info files go along; if anything else lies in the title's folder, such as your own photos, the folder stays. Delete for good frees the space right away and can't be undone. The trash lies on the same disk, in the library's folder .catodi-trash.

## What stays

What everyone watched, where they stopped, and the subtitles next to a film all stay with it. Catodi never overwrites a file, and it leaves a film alone while someone watches it.

## With Radarr and Sonarr

If they are connected through the [request service](https://docs.catodi.tv/requests/index.md), Catodi tells them about every change, so they follow a moved film and don't download a deleted one again. If you want a new copy of what you delete, tick Keep looking for it. Update the request service together with the server: with an older one Catodi can only warn you that they may download it again.

## Catodi may only read the folder

Then the page says so. In compose.yaml, take `:ro` off the folder's line under catodi, run `docker compose up -d`, and give user 1000 write access to the folder. To rule out any change, leave `:ro` there: everything else works the same.

## In Catodi Music

An admin can clean up duplicates there: songs that an album holds twice. Open Admin → Duplicates. Each one shows which file stays and why: lossless before MP3, then the higher quality, the better tags, the older file. Tap another file to swap. Clean all shows the full list first. Files that may be two recordings, because their length or name differs, wait for your choice. The same song on two albums is no duplicate: it stays on both.

Playlists, likes and plays move to the file that stays. Move to trash is also in the menu of every song and album. Deleted files wait 30 days in Admin → Trash; a restored duplicate comes back as a song of its own.

If Catodi Music may only read the folder, take `:ro` off the folder's line under catodi-music in compose.music.yaml and run `docker compose -f compose.music.yaml up -d`.
