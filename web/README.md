# The web app

The engine of don't get nervous!: script parsing, speech tracking, memorisation, reports, the AI coach and Google Drive sync, in TypeScript for the browser.

## How the code is organised

Everything the engine needs has a browser API or a small library: speech, audio, OCR, PDF and Word reading, Unicode tables and network requests. Plain TypeScript keeps the page small and quick to load, and debugs in any browser.

Two rules keep it in shape:

- **One module, one folder.** `src/<Module>/` holds a module, and `test/<Module>/` its tests. `npm run deps` keeps the modules in their dependency graph.
- **Recorded fixtures.** `fixtures/` records parsed scripts, match units, tracker runs on recognised speech, and the exact sync files. The tests must reproduce that output.

## Commands

- `npm run check`: typecheck with ts-rust, the module graph, the Node tests, then the browser tests in Chromium and WebKit.

The compiler is [ts-rust](https://github.com/pingdotgg/ts-rust), installed as the `typescript` package.

## iPad/iPhone and offline demo

From `web/` on the Mac:

1. Install the local CA tool once: `brew install mkcert`. Run `mkcert -install` to create and trust the local CA on the Mac.
2. Run `npm run app:https` for development. Open the printed HTTPS LAN address on the tablet or phone, on the same network. Port 5195 must be free. With mkcert missing, the script falls back to HTTP; that cannot test the mobile microphone or offline installation.
3. On the Mac, run `mkcert -CAROOT` and AirDrop **only** the `rootCA.pem` file from that folder to the test device (rename a copy to `rootCA.cer` if needed). Never share the CA private key. On iOS/iPadOS, open the certificate and install the downloaded profile under Settings → General → VPN & Device Management. Then enable full trust for that CA under Settings → General → About → Certificate Trust Settings. Verify Safari opens the HTTPS address without a certificate warning.
4. For the offline stage build, run `npm run app:build`, then `npm run app:https -- --preview`. Open the same HTTPS URL in Safari. Share → Add to Home Screen (enable Open as Web App if offered). Launch from the new icon while online, allow the shell to finish installing, then enable Airplane Mode, close and reopen the installed app. Repeat on the actual stage device. Use the same IP and port for rehearsals and the demo; a different origin has separate storage.

Development mode deliberately does not register a service worker. If switching from preview back to development at the same origin, unregister the installed worker in browser developer tools before loading development, or use a separate development origin; avoid clearing stored rehearsal data. The built app precaches its own static shell only, with anonymous requests; Google Drive, AI, and browser speech services remain outside the cache. Offline app launch does not guarantee offline speech recognition, sync, AI, or permanent storage; prepare scripts and local speech capability ahead of time. Safari and the installed app may have separate permissions and storage. See `../docs/research/real-device-test-plan.md`.

Updates install in a separate cache and wait while the old app is open. The app emits the window event `dgn:update-ready` (its detail is the service worker registration); future UI can call `activateAppUpdate(registration)` after saving and reload on `controllerchange`. No forced reload or update UI is included.

## Browser notes

- **Chinese word boundaries.** The browser segments Chinese with ICU's dictionary. Matching works on characters, so tracking is the same across browsers, but the word list can differ. Per-word data with stored word texts is remapped to local word boundaries (takes use character ranges, falling back to a word diff); takes without word texts keep their positions.
- **English content words.** A word list with context rules decides which words are function words.
- **Speech.** The Web Speech API, on-device when the browser offers it. Cloud recognition is used only when the app allows it. Browsers give no word timings, so the trackers' untimed path is used.
- **Sign-in.** Google Identity Services' token model, with no refresh token.
- **Keeping data.** A Safari tab deletes the site's IndexedDB after seven days of browsing without a visit, and Private Browsing refuses Blobs in IndexedDB, so recordings are stored as bytes. A Home Screen install keeps the data while it is used; Drive sync is the backup.
