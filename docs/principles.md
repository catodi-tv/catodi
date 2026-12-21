# Principles

The owner's ground rules for Catodi (23 Nov 2026). They apply to every plan, spec, package and review. When a design choice conflicts with one of them, the principle wins, or the conflict goes to the owner.

## 1. Setup simplicity is king

- For the server: one compose file (server, transcode worker, Postgres), sane defaults, working the first time without reading anything.
- For users: joining a household is one invite link: it carries the server's address and the person's sign-in, and
  opening it (in the app or a browser) joins. Otherwise people type the server's address like a website: no scheme
  and no port needed (owner, 3 Dec 2026, D28).
- For devices: every client connects the same way on every platform: the invite link or the typed address. A TV
  signs in with a code approved on a phone. The apps may quietly offer a server they find on the network; it is never
  announced as a feature.

## 2. It just works: very few settings

- No endless settings for the 1% of admins. Pick a good default and remove the knob.
- A setting exists only if a real household needs to change it. Each one has a reason written next to it in the docs.
- Special setups are handled through AI: the docs explain every setting and what it does. They are always up to date (generated from or checked against the code), so an AI can read them and set things up correctly.

**Playback just works (owner, 27 Nov 2026).** Video and music playback must work flawlessly: high quality and
resilient, "nothing of that cheap crap". Every failure mode (stalls, seeks, restarts, hard codecs such as DTS, TrueHD
and HDR, a slow NAS, paused or busy workers, network drops) gets an automated reproduction, a fix at its root cause
and a test. Whoever finds an issue starts on its fix at once; only changes to how the apps are used need the owner's yes.

## 3. Transcoding problems are easy to collect and fix

- Every failed or degraded playback leaves a report with everything needed to fix it:
  - client and device capabilities;
  - the file's streams;
  - the playback decision and its reason;
  - the worker and its hardware;
  - the ffmpeg command and the end of the ffmpeg log;
  - the timings.
- Users and admins can send a report with one tap. Developers can read reports in a structured form, through the API or MCP.
- Reports are redacted: no tokens or secrets.

## 4. AI first

- **For admins:** setting up and running the server through AI (MCP) is a first-class path, not an afterthought. Every admin task has a tool, and tools explain themselves.
- **For the developer (owner):** the codebase is easy for AI agents to work in. That means clear structure, specs next to the code, typed contracts, fast checks and small packages.
- **High confidence before every release:** an automated test matrix proves that server, every client (web, Android, iOS, Android TV, LG webOS, Samsung Tizen) and transcoding on every hardware backend (NVIDIA, Intel iGPU and Arc, Apple M) work. This includes real devices and real GPUs where possible. A release that has not passed the matrix does not ship.

## 5. Testing phase until v1

- Until the owner says "v1", Catodi is in a testing phase. Breaking changes are fine: no backwards compatibility, no deprecation periods.
- **Schema migrations are allowed** (D25, 26 Nov 2026): Drizzle generates one migration per wave and the server applies them at start, so staging keeps its data. A reset stays the emergency option for a destructive change. Builders never write migrations; the orchestrator generates them at the merge.
- Prefer the clean design over keeping old builds or old data working. Reinstall and reset are acceptable.
- This principle ends only when the owner declares v1.

## 6. Lean, so new ideas stay cheap

- Few moving parts, few dependencies, small codebase.
- The core, the products (Catodi, Catodi Music) and the transcode workers build, test and deploy separately in the pipeline.
- Keep the structure simple enough that experiments can be added without a rewrite.

## 7. Clean, snappy UI with tasteful motion

- The UI is clean and fast first. Every interaction answers at once; nothing waits for an animation.
- Animations and effects are welcome: focus glow, card lift, smooth transitions, a bit of CRT warmth. But they
  never cost snappiness:
  - they run on transform and opacity only;
  - they never delay input or navigation;
  - they fit the frame budget on the weakest device (the 2021 LG C1);
  - they respect reduced motion.
- An effect that drops frames on a weak TV is turned down or off on that device class, never kept at the cost of
  speed.

## 8. The cat as mascot

The cat from the logo (the solid cream cat peeking from behind the object) shows up where it makes sense, never
where it gets in the way. Where exactly is still open; ideas to try:

| Moment | Idea |
|---|---|
| Empty states | The cat peeks over an empty row: "Nothing here yet" |
| All caught up | The cat sleeps on the warm TV: "You're all caught up" |
| Loading on a slow device | The cat's ears appear over the edge while the first cards load |
| Playback problem | The cat tangled in a cable, next to the one-tap "Report a problem" |
| Offline / server unreachable | The cat looks for the server behind the TV |
| First run and onboarding | The cat welcomes you and walks through the three setup questions |
| Request available | The cat brings the new title in a notification |
| TV screensaver | The cat curls up on top of the CRT while the TV idles |
| Kids mode | A playful version of the cat |

Rules: it is small, brief and never blocks anything. It never appears in the player during playback, respects
reduced motion, and keeps the same look as the logo. Fewer, good appearances beat many.

## 9. Our own code, our own licence

Every line is written fresh or comes from the owner's own code; none comes from another media server.

