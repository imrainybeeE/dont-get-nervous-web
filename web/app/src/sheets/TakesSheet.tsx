import { useLayoutEffect, useRef } from "react";
import { TakeMode } from "../../../src/RehearsalAnalysis/index.ts";
import { Button } from "../components/Button.tsx";
import { fixBeside } from "../data/messages.ts";
import { stoppedAt, useTakes, type TakeRow } from "../data/takes.ts";
import { Sheet } from "./Sheet.tsx";

const dayTime = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

export function duration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
function kind(row: TakeRow, reached: number | undefined): string {
  const name = TakeMode.isBlackout(row.mode) ? "Blackout" : row.mode.kind === "drill" ? "Drill" : row.mode.kind === "timed" ? "Timed run" : "Run";
  const stopped = stoppedAt(row, reached);
  return stopped === undefined ? name : `${name}, stopped at ${Math.round(stopped * 100)}%`;
}

/** Every take of the open tab, newest first; choosing one opens its report. */
/** The same measures on every row: how accurate the words said were, and, once words fade, how many came from memory. */
function evidence(row: { fromMemory: number; accuracy: number }): string {
  const accurate = `${Math.round(row.accuracy * 100)}% accurate`;
  return row.fromMemory > 0 ? `${accurate} · ${Math.round(row.fromMemory * 100)}% from memory` : accurate;
}

/** The takes side by side, oldest first: how accurate each was, and how much of it came from memory. A tap opens one.
 *  The list below says the same in words, so this is for the eye and the pointer only. */
function Timeline({ rows, numbers, reached, onOpenTake }: {
  rows: readonly TakeRow[]; numbers: ReadonlyMap<string, number>; reached: ReadonlyMap<string, number>; onOpenTake(takeID: string): void;
}) {
  const shown = [...rows].reverse().slice(-timelineTakes);
  const memory = shown.some(row => row.fromMemory > 0);
  const drill = shown.some(row => row.mode.kind === "drill");
  const stopped = shown.some(row => stoppedAt(row, reached.get(row.id)) !== undefined);
  return <div className="takes-timeline" aria-hidden="true">
    <div className="takes-bars">
      {shown.map(row => <button key={row.id} type="button" tabIndex={-1} className="takes-bar" data-kind={TakeMode.isBlackout(row.mode) ? "blackout" : row.mode.kind}
        title={`Take ${numbers.get(row.id) ?? ""} · ${kind(row, reached.get(row.id))} · ${evidence(row)}`} onClick={() => onOpenTake(row.id)}>
        {/* The track is the whole script; the shaded part is how far the take got, and the fills are shares of that part. */}
        <span className="takes-bar-track" style={{ "--takes-reached": stoppedAt(row, reached.get(row.id)) ?? 1 } as React.CSSProperties}>
          <span className="takes-bar-reach"/>
          <span className="takes-bar-accurate" style={{ "--takes-share": row.accuracy } as React.CSSProperties}/>
          {memory && <span className="takes-bar-memory" style={{ "--takes-share": row.fromMemory } as React.CSSProperties}/>}
        </span>
        <span className="takes-bar-number">{numbers.get(row.id)}</span>
      </button>)}
    </div>
    <p className="takes-key"><span className="takes-key-accurate">Accurate</span>{memory && <span className="takes-key-memory">From memory</span>}
      {stopped && <span className="takes-key-unreached">Not reached</span>}{drill && <span className="takes-key-drill">Drill</span>}</p>
  </div>;
}
const timelineTakes = 24;

export function TakesSheet({ scriptID, demo, open, onClose, onOpenTake, returnTo }: {
  scriptID: string; demo: boolean; open: boolean; onClose(): void; onOpenTake(takeID: string): void;
  /** The take whose report just closed back to this list: its row takes focus. */
  returnTo?: string;
}) {
  const { controller, state } = useTakes(scriptID, demo);
  const count = state.rows.length;
  const placed = useRef<string | undefined>(undefined);
  // On reopening from a report, focus goes to that take's row (once; if its take was deleted, Sheet moves focus on).
  useLayoutEffect(() => {
    if (!open) { placed.current = undefined; return; }
    if (!returnTo || placed.current === returnTo) return;
    // A take deleted from its report is gone from the list: the take now in its place (the next older, else the next
    // newer) takes focus instead.
    const number = state.numbers.get(returnTo);
    const neighbour = state.rows.some(row => row.id === returnTo) || number === undefined ? returnTo
      : [...state.rows].sort((a, b) => Math.abs((state.numbers.get(a.id) ?? 0) - number + 0.5) - Math.abs((state.numbers.get(b.id) ?? 0) - number + 0.5))[0]?.id;
    if (!neighbour) return;
    const row = document.querySelector<HTMLElement>(`.slab-sheet[aria-label="Takes"]:not([inert]) [data-take="${CSS.escape(neighbour)}"]`);
    if (!row) return;
    // A notice (Deleted take 2 · Undo) may cover the foot of the sheet: the row scrolls clear of it (scroll-margin).
    const place = () => { row.focus(); row.scrollIntoView({ block: "nearest" }); if (document.activeElement === row) placed.current = returnTo; };
    place();
    // WebKit can refuse focus to a row of a sheet shown in this same frame; the next frame it takes it.
    if (placed.current === returnTo) return;
    const frame = requestAnimationFrame(place);
    return () => cancelAnimationFrame(frame);
  }, [open, returnTo, state.rows]);
  return <Sheet title="Takes" open={open} onClose={onClose} detail={demo ? <span className="sheet-muted">Demo</span> : undefined}>
    {state.message ? <div className="sheet-error" role="alert"><p>{state.message.text}</p>{fixBeside(state.message, "Try again") && <p>{state.message.fix}</p>}
        <Button onClick={() => void controller.refresh()}>Try again</Button></div>
      : state.loading && !count ? <p role="status">Loading your takes…</p>
      : !count ? <section><h1>No takes yet</h1><p>Rehearse this tab and each take shows up here with its report.</p></section>
      : <section>
        <h2>{count === 1 ? "1 take" : `${count} takes`}</h2>
        {count > 1 && <Timeline rows={state.rows} numbers={state.numbers} reached={state.reached} onOpenTake={onOpenTake}/>}
        <ul className="sheet-rows">
          {state.rows.map((row, index) => <li key={row.id}>
            <button type="button" className="sheet-row takes-row" data-take={row.id} onClick={() => onOpenTake(row.id)}>
              <span><span className="sheet-row-text">Take {state.numbers.get(row.id) ?? count - index} · {kind(row, state.reached.get(row.id))}</span><span className="sheet-small">{dayTime.format(row.startedAt)}</span></span>
              <span>{row.duration < 1 ? evidence(row) : `${evidence(row)} · ${duration(row.duration)}`}</span>
            </button>
          </li>)}
        </ul>
      </section>}
  </Sheet>;
}
