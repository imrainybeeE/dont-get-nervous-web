# don't get nervous! (working name)

A script-memorisation coach for school speeches and pitches, in English, Malay and Chinese. It ships as a web app: `web/` holds its engine and `web/app/` its interface. Built for the school's AI in Action competition.

## What we never compromise on

1. **It clearly helps learning, and it is not a game.** No points, streaks, XP, levels or leaderboards. Progress is shown as learning evidence (words from memory, trouble spots, pace).
2. **It is not a data-collection app.** On-device by default. Script text, audio and rehearsal data never leave the user's devices, except to the user's own Google Drive (sync, in the hidden app-data folder) and the cloud AI provider the user chose for the AI coach and the judge. Where the browser can't keep speech recognition on the device (Safari), the app asks once per device before using the browser's speech service, says audio may go to Apple or Google, remembers the answer and lets Settings change it. No accounts, analytics or telemetry.
3. **The user writes the speech.** The AI coaches; it never edits a script directly. Script changes are proposals the user accepts. The judge never writes a model answer: its feedback points to the script's own sentences.

## The ways to hurt yourself

1. **Leaking secrets.** A student's API keys and Google tokens live only in the device's IndexedDB secrets store. Never write them to synced data, files, logs, or briefs. The one exception, by the owner's decision: the web app ships its own OpenRouter key, `VITE_OPENROUTER_KEY` in `web/app/.env.local` (git-ignored), so students need no key. Anyone can read it from the app, so it must stay a free key with no credit, and it is never committed.
2. **Leaking private material.** `samples/private/` holds the user's own recording and script, and `docs/` holds their planning notes; both are git-ignored. So is `web/fixtures/private/`. Keep them out of commits, out of anything published, and out of briefs to other models.
3. **Breaking stored data.** Each module's `Types.ts` is a shared contract that other modules and stored data depend on. Change it deliberately: anything Storage persists or syncs needs a migration in `Storage/Schema.ts` when it changes. Every app version that may still be syncing must read what the others write.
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

- AI runs in the cloud. Providers are tried in the order in `AppSettings.ai.providers`, by default OpenRouter (`OpenRouterProvider.recommended`, with its backups ending in the free router `openrouter/free`), then Claude Haiku 5.5 at low effort, then Gemini; one without a key is skipped, and on the web OpenRouter falls back to the built-in key. A fresh device has every provider switched off until the student turns one on (the coach and judge offer one tap for the free AI). Usage running out (OpenRouter's free daily cap, Claude billing or a spend cap) moves to the next provider; ordinary rate limits retry; being offline ends the turn.
- Drills: going back to the range's first word after starting it, said in either strictness or tapped, ends that attempt as failed; going back or tapping within the range makes it not clean. This rule is final: a drill finding counts only if it breaks it.
- Sync goes through Google Drive's hidden app-data folder. Local data lives in IndexedDB.

## Web

`web/` holds the engine and the app. Local data lives in IndexedDB; a student's API keys and Google tokens live only in the device's IndexedDB secrets store, never in synced data; speech recognition runs on-device when the browser offers it, and goes to the browser's cloud recogniser only when the app passes `allowCloud`.

- A module's tests live in `web/test/<Module>/`, with files named after what they test.
- Each module's `index.ts` is its public API. Modules import each other only through `../<Module>/index.ts`, in the dependency graph `npm run deps` checks; tests may import any file. `src/Support/` holds helpers that any module may use.
- Every behaviour change comes with a test.
- Helpers for a data type live on a same-named const object: `Script.make({...})`, `Script.revision(script)`, `TokenStatus.isSaid(status)`.
- Types: data types are plain data (`interface` and unions), so they survive IndexedDB and `structuredClone`; ranges are `Support/Range.ts`; UUIDs are uppercase strings; `Date` stays `Date`; binary data is `Uint8Array`; optionals are `undefined`, never `null`. Enums are unions of strings, or of objects tagged `kind`. Classes are for services and for objects whose methods carry state (trackers), which get `copy()` so callers can keep a snapshot.
- JSON coding: every type that is persisted or synced gets `encode`/`decode` functions that produce and read exactly the sync format (`Support/JSONCoding.ts` lists the rules); `web/fixtures/` holds recorded sync files, and tests compare against them.
- Errors: an error type is `class <Name> extends Error` with a `reason` union. `async` work takes an `AbortSignal` for cancellation; streams are `Support/AsyncStream.ts`. Observable classes extend `Support/Observable.ts`. Unicode: `Support/Text.ts` gives graphemes, character properties, trimming and folding; string indices are UTF-16 offsets.
- Browser APIs (IndexedDB, fetch, SpeechRecognition, MediaRecorder, Google Identity Services) are injected, so the tests run in Node with fakes. No `any`; `!` only where the index is provably in range.

## Verifying

- Web: `cd web && npm run check` (ts-rust typecheck, the module graph, Vitest in Node, then Chromium and WebKit).
- Every fix gets a test that fails on the code before it. Tests that need the microphone, live API keys, or a Google sign-in are opt-in: say which ones you could not run.

## Where things live

- `web/src/` holds all non-UI logic, one module per concern; `npm run deps` checks the dependency graph.
- `samples/pitch-*.txt` are sample scripts in each language; `samples/private/` is git-ignored.
- The owner keeps planning notes outside the repo; they are not needed to work on the code.
- The remote is `origin` (github.com/imrainybeeE/dont-get-nervous-web), and `main` is the only branch.
