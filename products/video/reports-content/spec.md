# Content problem reports

`video.content-reports` (needs `core.db`, `core.events`, `core.audit`, `core.identity`, `core.access`,
`core.profiles`, `video.catalog`). **Builder: W4.8.** Contract: `packages/contract/video/health.ts` (content
reports part). Not playback reports (`video.reports`, principle 3): these are about the **content** (wrong match,
bad subtitles, audio out of sync), sent by a person from a title or episode, and land in the admin inbox.

## Rules

- `content_report(id cr_, person_id, title_id, item_id, copy_id, problem, note, state, resolution, resolved_by,
  created_at, resolved_at)`. Problems: `wrong-match`, `wrong-language`, `bad-subtitles`, `audio-out-of-sync`,
  `bad-quality`, `missing-episode`, `other`.
- Anyone signed in may report what they can see (kids profiles too: a child can say "no sound"); the title, item
  and copy must be visible to them (`catalog.not-found`) and belong together (`content-report.mismatch`).
- The same open problem from the same person on the same title and item answers 200 with that report, its note
  replaced: no duplicates from double taps. At most 20 open reports per person (`content-report.too-many`).
- Admins list (open first, newest first) and resolve with `fixed` or `wont-fix` and a resolution text; the
  reporter sees state and resolution in `listMyContentReports`. Resolved reports are kept a year, then deleted by
  the daily `content-reports.prune` job.
- Events `content-report.created` (audience `admins`), `content-report.resolved` (audience the reporter and
  `admins`). Activity `content-report.resolved` (subject `cr_`, no values). No notifications (D6): the admin page and
  MCP show the open count.
- Reports from one person are serialised by an advisory lock, so a double tap and the cap hold under races. A copy
  needs its item (`content-report.mismatch` otherwise). Names are the English title name (or the original), with
  `S01E02` for an episode. The admin list pages by offset.
- A `wrong-match` report links to the identify flow (`title_identify`) in the admin app and in the tool's `next`.

## Routes and tools

| Route | Tool | Scope |
|---|---|---|
| `createContentReport`, `listMyContentReports` | – (people use the app) | – |
| `listContentReports`, `resolveContentReport` | `content_reports` (`list`, `get`, `resolve`) | `admin.read` (one scope per tool; resolving is bookkeeping, as `playback_reports`) |

## Errors and limits

`content-report.not-found` 404, `content-report.too-many` 409, `content-report.mismatch` 400, `catalog.not-found`
404. Note and resolution 1,000 characters; 20 open per person; pages of 200.

## Tests (acceptance W4.8)

Report, report again (one row, note replaced), the cap, resolve and the reporter sees it; a title outside the
person's libraries is refused; a mismatched item and title is refused.
