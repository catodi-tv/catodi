# Agent guide

Catodi is a household media server written from scratch (Bun, Hono, TypeScript, Drizzle, Postgres). It
shares a core library with Catodi Music. `CLAUDE.md` is a symlink to this file.

If `.local/AGENTS.local.md` exists, read it too: it holds this machine's setup and rules and overrides this file where
they differ.

Code contributions wait for v1 ([CONTRIBUTING.md](CONTRIBUTING.md)); issues and ideas are welcome.

## 1. Principles first

[docs/principles.md](docs/principles.md) beats every other document, this one included. In short:

1. Setup simplicity is king: one compose file, working the first time; joining is an invite link (address and
   login in one), otherwise the address typed like a website, with no scheme or port needed.
2. Very few settings: a setting exists only when a real household needs it, with a written `reason`.
3. Every failed or degraded playback leaves a redacted report with everything needed to fix it.
4. AI first: every admin task has an MCP tool; the code is easy for agents; a release needs a green matrix.
5. Testing phase until v1: breaking changes are fine, no compatibility code. Schema migrations are allowed: a branch that changes the schema generates its own (`bun run migration <name>`); the merge regenerates the later one on a number clash.
6. Lean: few dependencies, small code, no speculative abstractions, no config for values that never change.
7. Clean, snappy UI; motion on transform and opacity only, never at the cost of speed on the LG C1.
8. The cat mascot, small and never in the way.
9. Our own code: nothing comes from another media server (its code, names, data shapes or wire formats).

Then read [vision](docs/vision.md), [architecture](docs/architecture.md). Every module folder has a `spec.md`: read it
before changing the module.

## 2. Our own code (hard rule)

- Never copy, quote or fetch code, pull requests or diffs of another media server, and never call one's API to learn
  its shapes.
- Never in code, tests, fixtures or specs: another media server's names, DTO shapes or wire formats. No PascalCase
  JSON, no ticks. Names come from our own model (Title, Item, Copy, Version).
- Whoever read such code by mistake says so in the commit or review; someone who did not read it rewrites what it
  touched.

## 3. Git

- `LICENSE` is AGPL-3.0-or-later for the whole repo, with the app-store permission in `LICENSE-EXCEPTION.md`.
  No SPDX headers.
- Work on a branch; `main` is what the images are built from. A second branch at the same time gets its own worktree:
  `git worktree add .worktrees/<branch> -b <branch> && sh tools/wt-link.sh .worktrees/<branch>` (links `.local`, copies
  the dependencies; run `bun install` there instead when a `package.json`, `bun.lock` or `patches/` file differs).
- Commit subjects: at most 72 characters, saying what changed. The body says why, when the diff does not show it. A
  commit an agent made ends with a blank line and its `Co-Authored-By:` line.
- The repo is public, history included: no secrets, personal data, private hosts or addresses, or titles of someone's
  real library in files, branch names or commit messages.

## 4. Working rules

- **Agency:** whoever finds a bug or a weak spot fixes it right away, in the same branch where it was found, as a plain
  code change: no extra checks, app runs, browser or emulator rounds for it. Only something bigger that needs careful
  planning or testing gets its own branch. Never only a note. The project owner decides only changes to how the apps
  are used (behaviour and design choices), from a short yes/no list. Everything else: decide and do it.
- **Done means:** the feature, its MCP tool, its `spec.md`, and a `reason` for every new setting.
- **Docs move with the change:** whatever changes what a doc says (setup, ports, settings, a screen or flow, a tool)
  updates that doc in the same change: the docs pages in `sites/docs.catodi.tv` (then
  `bun run site-md`; docs.catodi.tv shows them from the next release on, [releasing.md](docs/releasing.md#the-docs)), the website (its own repo, [catodi-tv/catodi.tv](https://github.com/catodi-tv/catodi.tv)), `docs/` and the `spec.md`.
- **No compatibility code before v1:** a breaking change updates every caller in the same change.
- **Checks:** run `bun run lint:fix` (Biome's fixes) before any check, then `bun run check:changed`
  while iterating and `bun run check` before a change is done.
- **Tests:** regression tests for real logic; pure layout or glue needs none (no source-grep tests).
- **Bugs are fixed, not parked:** at the root cause, with a regression test.
- **Same behaviour in both apps**: core flows (sign-in, two-step, agent tokens and MCP,
  devices, consent and approve links, recovery, invites) share one client implementation (`packages/account`,
  `packages/account-ui`); each app only draws its own screens. A core feature is done only when both apps have it.
- **Casting runs on the device, never through the server**: the app finds and controls
  speakers on its own network; the server may be remote. Don't propose server-side discovery or control.
- **Playback first:** video and music playback must just work. Every failure mode found (stalls, seeks, restarts,
  codecs such as DTS/TrueHD/HDR, slow NAS, worker pauses, network drops) gets an automated reproduction, a fix at
  the root cause and a test.

## 5. Repo and checks

Layout in [architecture.md §2](docs/architecture.md#2-repo-layout), with its import rules. One Bun workspace per
folder under `core/*`, `packages/*`, `protocols/*`, `servers/*`, `workers/*`, `products/*`,
`apps/*` and `tools/*`. Root Biome, tsc, workspaces and checks skip the gitignored `.local/` and `.artifacts/`.
`products/music` holds the Catodi Music modules. The request service and its Radarr, Sonarr and Tidarr connectors
live in [catodi-requests](https://github.com/catodi-tv/catodi-requests), with a copy of `protocols/request`: change
both in step.

| Command | Does |
|---|---|
| `bun install` | Installs every workspace |
| `bun run check` | Root typecheck, Biome on the tree, root tests (`tools/*.test.ts`), notices, patches and migrations checks, then each workspace's `typecheck` and `test` scripts |
| `bun run check:changed` | The same for what differs from the merge-base with `main`: every quick step, touched workspaces and their dependents, Biome on touched files. A root config change checks everything. |
| `bun run lint:fix` | Biome with fixes; run it before any check |
| `bun run notices` | Regenerates `THIRD-PARTY-NOTICES.md`; the check fails when a dependency was added without it |
| `bun run format` | Biome with fixes |
| `bun run contract` | Regenerates `servers/catodi/openapi.json` and `packages/client/catodi.gen.ts` after a route or schema change; the check fails when they are stale |
| `bun run reference` | Regenerates `docs/reference/` (settings, env, errors, MCP tools) from the module registry |
| `bun run site-md` | Regenerates the docs' `llms.txt` and Markdown pages for AI agents after a change to a page in `sites/`; the check fails when they are stale |
| `bun run migration <name>` | Generates the next SQL migration of each server after a schema change; the check fails when one is missing |
| `bun run mcp-coverage` | Fails when an admin route has no MCP tool |

A new workspace has a `package.json` with a scoped name (`@catodi/<name>`), `"typecheck": "tsc --noEmit"` and,
once it has tests, `"test": "bun test"`, plus a `tsconfig.json` that extends the root `tsconfig.base.json`
(strict). Workspace dependencies use `"workspace:*"`.

Every non-trivial piece of logic leaves a `bun test` next to it. Tests use an injected clock, fakes and generated
fixtures; never real media, the real arrs or a live server.

## 6. Safety limits

- Catodi changes a media file only when an admin or an agent with `admin.write` asks, after showing what it will do.
  Nothing is ever overwritten, and a deleted file waits 30 days in the trash. Scans, jobs and the worker only read.
- No secrets in git, compose files, logs or chat. Dev-only throwaway passwords in dev compose are fine.

## 7. Local environment

- Repo-local folders (all gitignored): `.worktrees/<branch>` (worktrees), `.local/` (local-only data, `tools/` with
  ffmpeg) and `.artifacts/` (build outputs, recordings, screenshots).
- Test Postgres 17 with pgvector: `TEST_DATABASE_URL`, by default `postgres://catodi:catodi@127.0.0.1:55432/catodi`
  (superuser, test only; `sh tools/check/shared-db.sh` starts one). Create your own database or schema named after
  your branch and drop it when done.
- ffmpeg and ffprobe, the worker image's build: `.local/tools` (`sh tools/setup-local.sh` fetches them when missing;
  `export PATH=$PWD/.local/tools:$PATH`; never commit binaries). `bun run check` puts them first on PATH itself.

## 8. i18n

- Every user-facing string goes through `packages/i18n`, never a literal in a component or an error message.
- Languages: en, de, it, fr, es. English is the source; a missing key in any language fails the test.
- Server errors carry a stable `code` (and `next` for MCP); clients translate the code, not the text.
- Content languages (audio, subtitles, titles) use the `packages/lang` tables, not ad hoc strings.
