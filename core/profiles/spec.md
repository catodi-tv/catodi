# Profiles

`core.profiles` (needs `core.db`, `core.identity`, `core.audit`). Builder: W1.5. A person has one or more profiles
(Anna, and Anna's kids on the same phone). Watch state, lists and language choices hang on the profile.

## Owns

`profile`: `pr_` ID, person (foreign key, cascade), name (unique per person, 1–30 characters), `kidsMaxAge` (null =
grown-up; else 0, 6, 12 or 16), `pinHash` (argon2id of a 4–6 digit PIN, or null), `audioLanguages` and
`subtitleLanguages` (ordered BCP 47 base codes from `packages/lang`), `subtitleMode` (`off`, `forced`, `always`,
`foreign`: only when the audio is not in one of the profile's languages), `subtitleSize` (`s`, `m`, `l`; default
`m`) and `subtitleBox` (default true), the "Subtitle look" below, `chips` (content languages shown as
chips on cards; empty = the audio languages), `createdAt`.

`profile_device` (D20, W6.4): person, `device` (a random key the app makes once and keeps on the device, so it
outlives sign-outs, which end the `dv_` session), `deviceName` (what the device called itself when set), profile
(foreign key, cascade), `updatedAt`. Primary key person + device.

## Rules

- A person's first profile is made on first use (`list` or `active` finding none): named after the person, grown-up,
  audio language = the person's language, subtitle mode `foreign`. So identity never calls profiles.
- The person's first (oldest) profile stays grown-up, because a session with no profile selected acts as it:
  making it a kids profile, or deleting it while the next one is a kids profile, is refused
  (`409 profiles.first-grown-up`).
- A profile switch is a session attribute: `POST /api/v1/profiles/{pr}/select { pin? }` sets it on the calling
  session only (`identity.setProfile`). A session with no profile selected uses the person's first one; a person
  with exactly one profile never sees a picker.
- **PIN.** Selecting a profile that has a PIN needs it; kids profiles have none (they guard nothing). Wrong PINs: 5 per profile per 15 minutes, then
  `429 profiles.pin-throttled`; never a lock. `403 profiles.pin-required` without one, `403 profiles.pin-wrong`.
  Setting, changing or removing a PIN needs a grown-up profile active on the session. A locked account (ADMIN-25,
  core/identity) creates, changes (any field, a PIN included) and deletes no profile (`auth.account-locked`), so one
  visitor of a shared login cannot rename, lock or remove the others' profiles; selecting one, its list and its
  watched state stay open.
- **Kids mode.** `kidsMaxAge` filters titles by age rating, mapped per rating country (`packages/lang` gets the
  table in M2: e.g. FSK 12 and PG-13 both count as 12; unrated counts as 18). On a kids profile, admin and request
  routes are refused (`403 access.kids-profile`, core/access). A kids profile cannot edit profiles.
- Changing `kidsMaxAge` or deleting a profile updates every session that has it active (`identity.refreshProfile`);
  a deleted active profile falls back to the first one. The last profile of a person cannot be deleted
  (`409 profiles.last`).
- At most 8 profiles per person.
- **Subtitle look** (PG-5, TV-1, owner 5 Dec 2026). `subtitleSize` and `subtitleBox` set how the apps draw subtitle
  text: three sizes (a TV draws each step bigger for the couch) and a dark box behind the text, or only a dark edge
  around the letters. Reason: people sit at different distances and see differently, and some find the box hides
  too much of the picture; one choice per profile, so the TV, phone and browser agree. Changed in the player's
  subtitle menu and in profile settings (the TV shows it read-only there). Changing only these two on the active
  profile is allowed from a kids profile too: it is a display choice, not a guard.
- **Open this profile on this device** (D20). A device may name the profile it opens at sign-in. After a sign-in the
  clients read the person's device defaults and select theirs without showing the picker; a profile with a PIN still
  asks for it (selecting it does). No default, or one the person no longer has, shows the picker as before. Setting
  or clearing a default needs a grown-up profile active, so a kids tablet cannot switch itself to a grown-up profile.
  Deleting the profile deletes its defaults. The key is the device's own; an agent can change or clear a listed
  device, and a new device is set once on that device.

## Provides (`Profiles`, see `index.ts`)

`list(personId)`, `active(me)`, `languages(profileId)` (audio, subtitles, mode: the playback decision reads it in
M3), `textLanguages()` (every person's language and every profile's audio languages: what the catalogue keeps texts in).

## Routes

`GET/POST /api/v1/profiles`, `PATCH/DELETE /api/v1/profiles/{pr}`, `POST /api/v1/profiles/{pr}/select`,
`GET /api/v1/profiles/device-defaults`, `PUT/DELETE /api/v1/profiles/device-defaults/{device}`: own profiles only, no
admin routes.

## MCP

`profiles` (scope `watch`): `list` (profiles and device defaults), `set_device_default` (a listed device),
`clear_device_default`.

## Activities

`profile.created`, `profile.updated`, `profile.deleted` (subject the `pr_` ID, no params).

## Tests

Language priority order round-trips; PIN throttle with an injected clock; a kids profile is refused on an admin
route; selecting a profile affects only the calling session. Device defaults: set and read back from a fresh
session, the PIN still asked, cleared when the profile is deleted, refused from a kids profile, the MCP tool.
