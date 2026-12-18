# Prototypes

Design prototypes the interface was built from. None of this ships; the app's code is in `../src/`.

- `look-v2/`: the look of the workspace, as plain HTML and JavaScript. The app's tokens, glass and workspace motion were built from it, and `../scripts/capture.mjs --target prototype` still shoots it for comparison. `vendor/` is a copy of three.js.
- `blackout-final/`: the approved Blackout. It is the bar for the app's motion. Its demo scene and sparks are the app's own (`../src/blackout/`), so the two can't drift.
- `shared/`: a real rehearsal fed by a replayed transcript, so the prototypes animate the backend's actual word events.

With the dev server running (`npm run app`), open a prototype at `/prototypes/<name>/index.html`.
