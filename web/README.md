# The web app

Everything that ships lives here. `src/` holds the app's logic and `app/` holds its interface, both in TypeScript. The app is a static site, built with Vite and Preact, plus one Cloudflare Pages Function (`functions/api/claude.ts`) that holds the owner's Anthropic key for the free AI. Data stays in the browser's IndexedDB. The app goes online only for three things: the AI the student turns on (the free AI through that function, or the service of their own key), Google Drive if they sign in, and the browser's speech service where the browser has no on-device recogniser.

`src/` is the engine. Each module keeps its own tests, and `fixtures/` holds recorded output (parsed scripts, tracker runs on recognised speech and the exact sync files) that the tests reproduce.

## Layout

| Path | What it holds |
|---|---|
| `src/` | The logic, one module per concern, with no UI. |
| `app/src/backend/` | `Backend`, the one object the interface talks to. It opens storage, builds rehearsal sessions and connects the modules to browser APIs. |
| `app/src/data/` | Stores and hooks that turn backend state into what each screen shows. |
| `app/src/home`, `workspace`, `blackout`, `report`, `judge`, `settings`, `newdoc`, `sheets` | The screens. |
| `app/src/theme`, `glass`, `motion`, `mascot`, `slab` | Design tokens, the liquid-glass surfaces, springs, the coach buddy (a WebGL drop) and the 3D page. |
| `app/pwa/` | The service worker and its cache policy, so the app opens offline once installed. |
| `test/`, `app/test/` | Vitest tests for `src/` and `app/`. `test/<Module>/` holds a module's tests: files named after a type (`VerbatimTracker`) test it directly, `Fixtures` and `EdgeCases` check behaviour against recorded output, and `ReviewFindings`, `Audit` and `Hardening` files hold regression tests for bugs found in code reviews, each named for the bug it pins. `test/Browser/` runs in real Chromium and WebKit. |
| `app/scripts/wire/` | End-to-end checks that drive the app in a real browser. |
| `app/prototypes/` | Design prototypes the interface was built from. They are not shipped. |

## Modules

A module imports another only through its `index.ts`, and only from a module it is allowed to depend on; `npm run deps` (`scripts/check-deps.mjs`, which holds the graph) enforces both rules. A module depends only on modules above it in this table.

| Module | Job |
|---|---|
| ScriptModel | A script, parsed into paragraphs, sentences and words in English, Malay or Chinese, and the units the trackers match. |
| ScriptTracking | Follows the speaker through the script word by word, in word-for-word or meaning mode. |
| Memorise | Which words fade after clean takes, and when to offer a hint. |
| RehearsalAnalysis | A take's report: words said from memory, trouble spots, pauses, fillers and pace. |
| CoachAgent | The AI coach and judge, the tools they may call, and the providers they try in order. |
| Rehearsal | `RehearsalSession` runs one take from start to report, and `AnswerSession` runs one spoken answer to the judge. |
| SpeechIO | The microphone, the Web Speech API recogniser, and recording and playing back takes. |
| ScriptImport | Turns text, Word files, PDFs, web pages, photos (with OCR) and dictation into a script. |
| Storage | IndexedDB records and their migrations, backups, and the sync engine. |
| GoogleSync | Google sign-in and the Drive app-data folder. |

`Support/` holds helpers any module may use, such as Unicode handling, JSON coding and async streams.

## One take, end to end

1. `Backend.createRehearsalSession` builds a `RehearsalSession` from the script, its fade state and a `LiveSpeechSource`.
2. `LiveSpeechSource` opens the microphone once and shares it between the recogniser, the level meter and the recorder. Each recogniser result becomes a `TranscriptEvent`.
3. The session passes each event to the tracker, and the workspace marks every word as its status changes.
4. When the take ends, `ReportBuilder` writes the report, `FadeEngine` updates which words fade, and Storage saves the take and its audio.

## Commands

From `web/`, after `npm install`:

- `npm run app` starts the dev server, and `npm run app:build` builds the site into `dist-app/`.
- `npm run check` runs the whole check: the typecheck, the linter (oxlint), the module graph, the design-token check, the tests in Node, then the browser tests in Chromium and WebKit.
- `node app/scripts/wire/run.mjs chromium rehearse coach report` runs the named end-to-end checks (one per file in `app/scripts/wire/`) against a server of their own. Use `webkit` for Safari's engine. `npm run test:smoke` runs three that hold steady on CI's slower machine, as CI does after the check.
- `npm run coach` runs the engine from the command line: `track` replays a recorded transcript against a script, `dictate` turns one into text, and `judge` runs a question round.

The compiler is [ts-rust](https://github.com/pingdotgg/ts-rust), installed as the `typescript` package.

`app/.env.local` (git-ignored) holds two optional settings. `VITE_CLAUDE_PROXY=/api/claude` turns on the free AI: a student with no Claude key of their own is answered through `functions/api/claude.ts`, a Cloudflare Pages Function that adds the owner's key (the Pages secret `ANTHROPIC_API_KEY`) and allows only Haiku at low effort, within daily limits counted in the D1 database `wrangler.toml` binds. `VITE_GOOGLE_CLIENT_ID` is a Google OAuth web client ID; without it, the app offers no Drive sync.

The generated Unicode and Chinese tables are checked-in data; edit them only by regenerating them.

## Browser notes

- **Chinese word boundaries.** The browser segments Chinese with ICU's dictionary. Matching works on characters, so tracking is the same across browsers, but the word list can differ. Per-word data with stored word texts is remapped to local word boundaries (takes use character ranges, falling back to a word diff); takes without word texts keep their positions.
- **English content words.** A word list with context rules decides which words are function words.
- **Speech.** The Web Speech API, on the device when the browser offers it. Cloud recognition is used only after the student agrees. Browsers time a phrase at most, not each word, so each word takes the time it first appeared in the recogniser's interim results.
- **Sign-in.** Google Identity Services' token model, with no refresh token.
- **Keeping data.** A Safari tab deletes the site's IndexedDB after seven days without a visit, and Private Browsing refuses Blobs in IndexedDB, so recordings are stored as bytes. A Home Screen install keeps its data while it is used; Drive sync and backup files are the fallback.

## Testing on an iPad or phone

The microphone and the offline install need HTTPS, so the dev server runs with a local certificate:

1. Install the local CA tool once with `brew install mkcert`, then run `mkcert -install` to create and trust the local CA on the Mac.
2. Run `npm run app:https` and open the printed HTTPS LAN address on the device, on the same network. Port 5195 must be free. Without mkcert the script falls back to HTTP, which cannot test the microphone or offline installation.
3. Run `mkcert -CAROOT` and AirDrop **only** `rootCA.pem` from that folder to the device (rename a copy to `rootCA.cer` if needed). Never share the CA's private key. On iOS and iPadOS, install the downloaded profile under Settings → General → VPN & Device Management, then turn on full trust for it under Settings → General → About → Certificate Trust Settings.
4. To test offline, run `npm run app:build`, then `npm run app:https -- --preview`. In Safari, use Share → Add to Home Screen, open the app from its icon while online so it finishes installing, then turn on Airplane Mode and reopen it. Keep the same address and port: a different origin has separate storage.

The dev server registers no service worker. If you switch from the preview build back to the dev server at the same origin, unregister the installed worker in the browser's developer tools first. A new version installs in the background, and the app offers to reload into it.
