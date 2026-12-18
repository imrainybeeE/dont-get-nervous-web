# don't get nervous! (working name)

A script-memorisation coach for school speeches and pitches, in English, Malay and Chinese. It is a web app: `web/src/` holds its engine and `web/app/` its interface. Submitted to Ryze Hacks.

## What we never compromise on

1. **It clearly helps learning, and it is not a game.** No points, streaks, XP, levels or leaderboards. Progress is shown as learning evidence (words from memory, trouble spots, pace).
2. **It is not a data-collection app.** On-device by default. Script text, audio and rehearsal data never leave the user's devices, except to the user's own Google Drive (sync, in the hidden app-data folder) and the cloud AI provider the user chose for the AI coach and the judge. Where the browser can't keep speech recognition on the device (Safari), the app asks once per device before using the browser's speech service, says audio may go to Apple or Google, remembers the answer and lets Settings change it. No accounts, analytics or telemetry.
3. **The user writes the speech.** The AI coaches; it never edits a script directly. Script changes are proposals the user accepts. The judge never writes a model answer: its feedback points to the script's own sentences.

## The ways to hurt yourself

1. **Leaking secrets.** A student's API keys and Google tokens live only in the device's IndexedDB secrets store. Never write them to synced data, files, logs, or briefs. By the owner's decision, students need no key: the live site's free AI is the owner's Anthropic key, held only as the Cloudflare Pages secret `ANTHROPIC_API_KEY` and used only by `web/functions/api/claude.ts`. It never goes into the app bundle, a file or a commit, and the proxy's limits (one model at low effort, capped answers, daily limits per visitor and in all) stay, since anyone can call it.
2. **Leaking private material.** `samples/private/` holds the user's own recording and script, and `docs/` holds their planning notes; both are git-ignored. So is `web/fixtures/private/`. Keep them out of commits, out of anything published, and out of briefs to other models.
3. **Breaking stored data.** A module's `Types.ts` is a shared contract that other modules and stored data depend on. Change it deliberately: anything Storage persists or syncs needs a migration in `Storage/Schema.ts` when it changes. Every app version that may still be syncing must read what the others write, and `web/fixtures/` (recorded sync files and engine output) must still decode.
4. **Shipping flat motion.** Blackout (`web/app/prototypes/blackout-final/`) is the bar: every screen's motion matches or beats it, and every interaction answers the hand the moment it moves.
5. **Redesigning Home.** Home follows the user's sketches in `docs/design/sketches/` and `docs/ui-plan.md`, which interprets them (both git-ignored); a sketch outranks the plan, and Home gets defect fixes only. Every other screen may depart from both, boldly, when that better serves the user's checklist. A choice the sketches don't settle is listed in the plan's last section for the user to overrule.
6. **Rewriting recorded fixtures.** `web/fixtures/` is recorded test data; tests are fixed to match it, not the other way round.

## Hit every surface

Before calling a change done, check each entry that applies and say which did:

- **Devices.** The web app in Chromium and WebKit (Safari), on an iPad, a laptop or Chromebook, and a phone; touch, mouse and keyboard.
- **Languages.** English, Malay, and Chinese (`samples/pitch-en.txt`, `pitch-ms.txt`, `pitch-zh.txt`).
- **Strictness.** `verbatim` and `meaning`.
- **AI.** Each provider in order, a missing key, usage running out, a rate limit, and offline.
- **Sync.** Signed out, first sign-in, a second device, and a failed download.

## Rules

- AI runs in the cloud. Providers are tried in the order in `AppSettings.ai.providers`, and the app uses Claude Haiku 5.5 at low effort and Gemini; OpenRouter remains in the engine and the CLI only, and Settings takes no OpenRouter key. One without a key is skipped. On the web, a device with no Claude key of its own sends Claude's requests to the app's proxy when the build has `VITE_CLAUDE_PROXY`; that is the free AI. A fresh device has every provider switched off until the student turns one on (the coach and judge offer one tap for the free AI). By the owner's decision, Settings offers only three choices: the free AI, one Claude or Gemini key of the student's own (its service told by its prefix), or off. Usage running out (Claude billing, a spend cap or the proxy's daily limits) moves to the next provider; ordinary rate limits retry; being offline ends the turn.
- Drills: going back to the range's first word after starting it, said in either strictness or tapped, ends that attempt as failed; going back or tapping within the range makes it not clean. This rule is final: a drill finding counts only if it breaks it.
- Local data lives in IndexedDB. Sync goes through Google Drive's app-data folder, and only when the build has `VITE_GOOGLE_CLIENT_ID`; the live site has none, so it offers no sign-in.
- Speech recognition runs on-device when the browser offers it, and goes to the browser's cloud recogniser only when the app passes `allowCloud`.

## Code

- Each module's `index.ts` is its public API. Modules import each other only through `../<Module>/index.ts`, in the graph `web/scripts/check-deps.mjs` holds; tests may import any file. `src/Support/` holds helpers any module may use.
- Keep browser workarounds in the platform layer and say why in a comment.
- Helpers for a data type live on a same-named const object: `Script.make({...})`, `Script.revision(script)`, `TokenStatus.isSaid(status)`.
- Types: data types are plain data (`interface` and unions), so they survive IndexedDB and `structuredClone`; ranges are `Support/Range.ts`; UUIDs are uppercase strings; `Date` stays `Date`; binary data is `Uint8Array`; optionals are `undefined`, never `null`. Enums are unions of strings, or of objects tagged `kind`. Classes are for services and for objects whose methods carry state (trackers), which get `copy()` so callers can keep a snapshot.
- JSON coding: every type that is persisted or synced gets `encode`/`decode` functions that produce and read exactly the sync format (`Support/JSONCoding.ts` lists the rules); `web/fixtures/` holds recorded sync files, and tests compare against them.
- Errors: an error type is `class <Name> extends Error` with a `reason` union. `async` work takes an `AbortSignal` for cancellation; streams are `Support/AsyncStream.ts`. Observable classes extend `Support/Observable.ts`. Unicode: `Support/Text.ts` gives graphemes, character properties, trimming and folding; string indices are UTF-16 offsets.
- Browser APIs (IndexedDB, fetch, SpeechRecognition, MediaRecorder, Google Identity Services) are injected, so the tests run in Node with fakes. No `any`; `!` only where the index is provably in range.

## Verifying

- Web: `cd web && npm run check` (ts-rust typecheck, oxlint, the module graph, Vitest in Node, then Chromium and WebKit).
- Every fix gets a test that fails on the code before it. Tests that need the microphone, live API keys, or a Google sign-in are opt-in: say which ones you could not run.

## Where things live

- `web/README.md` maps the modules and follows one take through them.
- `samples/pitch-*.txt` are sample scripts in each language; `samples/private/` is git-ignored.
- The owner keeps planning notes outside the repo; they are not needed to work on the code.
- The remote is `origin` (github.com/imrainybeeE/dont-get-nervous-web), and `main` is the only branch.
