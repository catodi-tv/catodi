# Requests (Radarr, Sonarr, Tidarr)

People ask for a film, a series or an album in the app, and your own Radarr, Sonarr or Tidarr fetches it. With a request service, Discover also shows films and series your library lacks: out now, in cinemas, coming soon, with filters, a page for each, and a search for only what you don't have yet. Without one there is no request button and no Discover: Home already shows what is new in your library.

## How it works

The request service is a small container next to the server. Catodi hands each request to it, and its config file says which download app gets what, with which profile and folder. Catodi itself stores no download settings.

## 1. Get the config file

Save it next to compose.yaml as requests.yaml. Fill in your Radarr and Sonarr: their address, the quality profile, root folder and tags as they show them, and in pathMap where their folders are under Catodi's /media.

Only one of the two? Delete the block of the other. The quality profile, root folder and tags must already exist there. If you use no tags, remove the tags line.

[Download requests.example.yaml](https://docs.catodi.tv/requests.example.yaml)

## 2. Put the keys in a .env

The file holds no secrets: each `${NAME}` in it comes from a .env next to compose.yaml. The API keys are under Settings → General in Radarr and Sonarr.

```
REQUESTS_TOKEN=   # 32 characters or more: openssl rand -hex 32
RADARR_API_KEY=
SONARR_API_KEY=
```

## 3. Start it

The service is off unless you start the requests profile. Radarr and Sonarr must be reachable from its container.

```
docker compose --profile requests up -d
```

A file it can't read stops it with one line per field: `docker compose logs requests-arr`.

## 4. Connect it in Catodi

Admin → Requests → Add a target: a name, the kind, a language if it should take only requests in that language, and the address `http://requests-arr:8780`. Then Set token with your REQUESTS_TOKEN and Test: a refusal shows the service's own message. Add one target for films and one for series.

## 5. Set up the webhook

Set up webhook on the target lets Radarr and Sonarr tell Catodi the moment a file lands. When they can't reach your server's public address, fill in the address they can call, for example `http://catodi:7787`.

## Tidarr for Catodi Music

The same, next to compose.music.yaml: save the Tidarr example as requests-tidarr.yaml, put REQUESTS_TOKEN in the .env and start it.

[Download requests-tidarr.example.yaml](https://docs.catodi.tv/requests-tidarr.example.yaml)

```
docker compose -f compose.music.yaml --profile requests up -d
```

In Catodi Music, Admin → Requests, add a target with the address `http://requests-tidarr:8780` and set its token. A Tidarr reached inside your network over http needs no API key; if yours asks for one, set TIDARR_API_KEY and remove the # before apiKey in the file. Tidarr sends no webhooks: Catodi Music checks on the request every few minutes. New music is searched at Tidal through Tidarr 2, with covers that the apps load from Tidal; with an older Tidarr, or when Tidal finds nothing, MusicBrainz is searched as well. Add a target for artists too, and people can have every new album of an artist fetched by itself: a switch on the artist's page, which has Tidarr watch the artist.

Discover then also offers new releases and missing albums of the artists you play.

### A change is an edit and a restart

The service reads its file once at start. After an edit: `docker compose --profile requests restart requests-arr`.
