# Blackout

The approved Blackout (`app/prototypes/blackout-final/`) as a component the app mounts over the sheet. The room dims to
black and the speech appears one confirmed word at a time on one sliding line (docs/ui-plan.md 2.4, 4.5).

## Mounting it

```tsx
const [take, setTake] = useState<RehearsalSession>();
const enter = async () => setTake(await backend.createRehearsalSession(scriptID));
useBlackoutKey(() => void enter(), !take); // B, unless the student is typing

{take && <Blackout
  session={take}
  recede={sheetPageElement}
  onFinish={(outcome) => { void backend.saveRehearsal(outcome.result); markSheet(outcome.marks); }}
  onExit={() => { blackoutButton.focus(); setTake(undefined); }}
  onStartOver={() => void enter()}
/>}
```

| Prop | |
|---|---|
| `session` | A `RehearsalSession` that has not started. Blackout starts it once the room is dark (450 ms) and finishes it when it leaves, is given another session, or unmounts. |
| `onFinish(outcome)` | The take is over and the light is coming back: save `outcome.result`, mark `outcome.marks` (wrong and skipped words by token index, with what was heard) on the sheet. It fires 520 ms into the fade, when the sheet starts to show. Not called if the student left during the dim or straight after Start over. |
| `onRecoverStart?()` | The overlay has begun its exit fade; start restoring the workspace now, while the light comes back. |
| `onExit()` | The light is fully back: unmount Blackout. The page behind is focusable again, so move focus here; otherwise Blackout returns it to whatever had it before. |
| `onStartOver?()` | Shows Start over (and R). Blackout has already finished and discarded the take; pass a new `session`. |
| `recede?` | The light page. It sinks to 97% while dark and is `inert` so Tab can't wander under the overlay. |
| `sparks?` | Sparks on clean words and misses (default on; the plan makes them a setting). |

`outcome` also carries `fromMemory` and `wordCount` for the "Last take" line.

## What drives what

Blackout subscribes to the session and diffs each change in `lineModel.ts` (tested in `lineModel.test.ts`):

| Session change | On the line |
|---|---|
| A token goes from `pending` to `correct` / `approximate` / `unclear` | The word pops in letter by letter behind the caret; clean words spark. |
| A token is `substituted` or `skipped` | It lands grey and is held 700 ms (the tracker's live guess can still change). It turns red with the shake, edge flash, ripple and sparks once a later word lands or the hold ends; a skip gets the red underline, a miss shows what was heard. |
| A held or red token becomes right | It turns back and settles with a small pop. |
| A token returns to `pending` (the speaker restarted over unconfirmed words) | It leaves the line. Committed words stay; words past `liveCursor` dim. |
| `liveCursor` | Where the caret sits and the line glides to. |
| The live token gets a `hint` (the session's hint scheduler after a pause, or `requestHint()` from a peek) | Its first letter and a line for the rest appear after the caret; a full hint shows the word. |
| `audioLevel` 0 or `phase` paused | The caret dims. |
| `errorMessage` | Shown under the line with the controls; Pause becomes Try again or Resume. |
| Every token has a verdict, `liveCursor` is at the end, still listening | 600 ms later the take finishes and the light comes back; a word still held turns red first. |
| `phase` becomes `finished` (someone else finished it) | The light comes back. |

## Controls

Space or H, or a tap or click on the stage: peek (counts as a hint). P: pause and resume. R: start over. Escape: leave.
Moving the pointer shows Pause and Start over for two seconds. The top-right Exit appears for 2.5 seconds on entry and after a tap or click. Tab focuses Exit first and keeps it visible while focused; Space or Enter on it leaves. While Blackout is up it takes every unmodified key.
Calm motion (the system setting or `data-motion="calm"`) takes effect even during the take, stopping the shake, sparks and springs and shortening the Exit fade.

## Colours

Every colour is a `--blackout-*` custom property, falling back to Blackout's own black, white and green; set any of
them on `:root` or an ancestor to theme it (`Blackout.css` lists them). `--blackout-font` sets the line's face.

## Demo

`app/src/blackout/demo/index.html` (on the dev server, `/src/blackout/demo/index.html`) runs the prototype's demo take
through a real session with no microphone. Options: `?speed=3`, `?lang=ms|zh`, `?sparks=off`, `?hints=off`.
`window.startDemo()` starts a take, for `app/scripts/frames.mjs`.

## Checks

```sh
cd web
npx vitest run --config app/src/blackout/vitest.config.ts   # session changes to line events
node app/src/blackout/flows.mjs chromium                     # every interaction in a browser (temporary dev server)
```

## Backend this needs

`Backend.createRehearsalSession` takes the script's own fade settings, so every word the student hasn't faded yet
starts `shown`: peeks and pause hints do nothing on it, and the report doesn't count it as said from memory, although
Blackout shows no words. A Blackout take should treat every word as hidden
(`FadeSettings.make({ cleanRoundsToInitial: 0, cleanRoundsToHidden: 0 })`, as the demo does), which needs an option
on `createRehearsalSession`.
