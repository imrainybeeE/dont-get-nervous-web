# The buddy (liquid coach)

The app's AI buddy is a raymarched WebGL liquid drop with eyes suspended inside. The code lives only in
`web/app/src/mascot/` (the blob agent owns it); its tests are `web/app/test/mascot.test.ts`. This folder is the
workbench: a demo page that drives the app module directly, plus the evidence tools. The look agent owns where the buddy is placed (workspace/, coachMascot.ts, the screens) and the
tokens.

Serve: `cd web && npx vite --config app/vite.config.ts --port 5193 --strictPort --bypass-lock`, then open
http://localhost:5193/prototypes/blob-v2/index.html. Query parameters:
- `stage=1` shows only the buddy; `size=28` sets its size;
- `state=` sets the state; `scheme=dark`, `color=%23hex`, `fallback=1` and `still=1` are as named;
- `dock=1` shows the controls on the stage.

## Technique

- `sim.ts` is the CPU physics, at 240 Hz substeps:
  - underdamped springs give real overshoot;
  - Rayleigh drop modes m=2..5 use physical frequency and damping ratios;
  - ripple wave packets, a press dent, and a pinned base with a neck when dragged;
  - a reach toward a nearby cursor;
  - droplets: a press splash, a flick that breaks like a liquid jet into a bead chain, and merging back;
  - five states; reactions (clean, stumble, greet); a judge role; idle antics;
  - dozing after 40 s of quiet idle, which stops drawing.
- `shader.ts` is one fullscreen pass:
  - an SDF body smooth-min-merged with every sphere;
  - Fresnel against a procedural studio, refraction, and Beer–Lambert absorption;
  - analytic eye ellipsoids with a catch-light that widens when small;
  - an inner caustic crescent, internal currents, and a tinted shadow and caustic on the page;
  - output with premultiplied alpha solved against the page colour.
- `liquid.ts` handles colour, size, input and the loop:
  - colour: the `--accent` hue at a lightness and saturation normalised per scheme (`liquidColor`);
  - small mode below 48 px: eyes up to +45%, less absorption, closer droplets;
  - the overflow canvas;
  - input, for buttons only.
  - It runs on the app's shared `frame` loop and `motionPreferences`.

## Personality

The eyelids carry most of it: the shader cuts the eye beads with lids driven by `sim.eyeMood` (happy, worried, and
each eye's squint).
- **Happy arcs (^ ^):** after a clean run, during the greeting, while giggling, and while being petted.
- **Worried droop:** after a stumble, and in error.
- **One-eyed "hmm":** while thinking, swapping eyes now and then.
- **Flat and unimpressed:** after a burst of pokes, when it also scoots away; it forgives you with a blink.

Behaviours: slow mouse strokes over it are petting (it leans into the hand and purrs); a double take when the cursor
returns after 2.5 s away; a tickle giggle on fast back-and-forth strokes. Idle antics (a bead pop, a stretch, a
shake, hiccups, a look around) run only while idle and never within 4 s of a state change.

## API (`mascot/liquid.ts`)

`createLiquid(el, { state, role, theme: { color, scheme, surface }, overflow, forceFallback, forceStill })` returns:
- setState, setLevel(0..1), setTheme, setRole, setVisible;
- poke(), react("clean" | "stumble"), greet(), destroy().

A `<button>` host is interactive:
- press, drag, flick, hover reach, and Enter or Space;
- a drag never fires click;
- it dispatches `liquid:press`, `release`, `dragstart`, `drag`, `dragend` (detail dx, dy, vx, vy, flick) and `merge`;
- the focus ring is drawn above the canvas.

Any other host is decorative and aria-hidden. `mascot/Buddy.tsx` is the React wrapper: `<Buddy state role label? onActivate? className ref />`.

## Rules learned the hard way

- The loop never steps time backwards. A negative dt froze a blink and hid the eyes for seconds; `sim.step` ignores dt ≤ 0.
- Keep wave slope (amplitude × wavenumber) under about 0.15. Steeper waves shatter the highlight, and refraction hides the eyes.
- The step-size safety factor uses the steepest ripple plus 35% of the rest. Summing every ripple made the listening state cost 36 ms of GPU time.

## Evidence (`evidence/`)

- States, light and dark: `{idle,listening,thinking,speaking,error}-{light,dark}.png`.
- Reactions: `{clean,stumble,greet}-{light,dark}.png`.
- Pointer: `hover-light.png`, `press-light.png`, `drag-{light,dark}.png`, `flick-{light,dark}.png`, `touch-light.png`.
- 28 px, 3×, every state in light and dark: `small-28-chromium.png`, `small-28-webkit.png`.
- `themes.png`, `fallback.png` (the CSS fallback and the reduced-motion still, in light and dark), `focus-{light,dark}.png`.
- `perf.json` (Apple M3 at DPR 2): the page idles at 16.7 ms per frame (95th percentile 16.8) with 5.5 ms of GPU time. Interaction is 16.7 / 16.8 with 11.8 ms. The 280 px stage while being dragged uses 13.2 ms of GPU time.
- `liquid-demo.mp4`. Playwright records at a low frame rate, so judge motion from the strips.
- Personality: `pet-light.png`, `pokes-light.png`; the reactions above show the happy and worried lids.
- Real app header at 28 px, Chromium and WebKit, light and dark, 3×: `app/header-sheet.png` (shot from the look agent's server on 5410).
- 20 px (the coach's thinking row): `small-20-chromium.png`.
- Tools, run from `web/`:
  - `capture.mjs [scenario…] [--scheme dark] [--engine webkit]`; scenarios include pet and pokes;
  - `small.mjs [--size 28] [--engine webkit]`;
  - `header.mjs [--engine webkit] [--base http://localhost:5410/]`;
  - `probe.mjs`.
- Tests: `npx vitest run --project node app/test/mascot.test.ts --maxWorkers=1`.
