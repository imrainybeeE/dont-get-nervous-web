// A take that was cut off (the tab closed, the device slept, the app crashed) waits in its journal until the student
// decides. Keep saves it like any take; Throw it away waits behind an Undo, since discarding can't be reversed.
import { useEffect, useRef, useState } from "react";
import { useDocumentSnapshot } from "../data/documents.ts";
import { useRehearsalRecovery, type RecoveryOffer } from "../data/rehearsal.ts";
import type { ToastAction } from "./controller.ts";
import "./recovery.css";
import { noticeName } from "../data/shortTitle.ts";

const time = new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });
const length = (seconds: number) => {
  const s = Math.max(0, Math.round(seconds));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60 ? `${s % 60} s` : ""}`.trim();
};
const undoWindow = 6000;

export function RecoveryNotice({ toast, onKept, onThrown }: {
  toast(text: string, action?: ToastAction): void;
  /** A kept take (in the library in use): the workspace may offer its report. */
  onKept(takeID: string, scriptID: string): void;
  /** The notice went with the button that had focus: the workspace puts focus back. */
  onThrown(): void;
}) {
  const { controller, state } = useRehearsalRecovery();
  const snapshot = useDocumentSnapshot();
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(new Set());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  // Leaving the workspace mid-Undo still throws the take away, as the toast said it would.
  useEffect(() => () => {
    for (const [takeID, timer] of timers.current) { clearTimeout(timer); void controller.discard(takeID); }
  }, [controller]);

  const offer = state.takes.find(take => !leaving.has(take.takeID));
  if (!offer && !state.errorMessage) return null;
  const tabName = (take: RecoveryOffer) => {
    for (const document of snapshot.documents) {
      const tab = document.tabs.find(t => t.script.id === take.scriptID);
      if (tab) return document.tabs.length > 1 ? `“${noticeName(tab.script.title)}” in ${noticeName(document.title)}` : `“${noticeName(document.title)}”`;
    }
    return "a script";
  };
  const throwAway = (take: RecoveryOffer) => {
    setLeaving(current => new Set(current).add(take.takeID));
    onThrown();
    timers.current.set(take.takeID, setTimeout(() => { timers.current.delete(take.takeID); void controller.discard(take.takeID); }, undoWindow));
    toast("Take thrown away", { label: "Undo", run: () => {
      clearTimeout(timers.current.get(take.takeID));
      timers.current.delete(take.takeID);
      setLeaving(current => { const next = new Set(current); next.delete(take.takeID); return next; });
    } });
  };
  const keep = async (take: RecoveryOffer) => {
    await controller.save(take.takeID);
    if (!controller.getSnapshot().errorMessage) onKept(take.takeID, take.scriptID);
  };
  const busy = offer !== undefined && state.busyTakeID === offer.takeID;
  return <section className="recovery" aria-labelledby="recovery-title">
    {offer && <>
      <p id="recovery-title" className="recovery-title">
        {offer.phase === "finished" ? "A take wasn't saved" : "A take was cut off"}
      </p>
      <p className="recovery-text">
        Your take on {tabName(offer)} from {time.format(offer.startedAt)}{offer.duration >= 1 ? ` (${length(offer.duration)})` : ""} {offer.phase === "finished" ? "finished but wasn't saved" : "stopped before it finished"}. Keep what was said?
      </p>
      <div className="recovery-actions">
        <button type="button" className="seg" disabled={busy} onClick={() => throwAway(offer)}>Throw it away</button>
        <button type="button" className="seg glass glass--tint glass--tint-inset" disabled={busy} aria-busy={busy || undefined} onClick={() => void keep(offer)}>Keep it</button>
      </div>
    </>}
    {/* The controller's text is a raw exception message; never show it. */}
    {state.errorMessage && <p className="recovery-error" role="alert">{offer
      ? "That didn't work this time. The take stays here until you choose; try again."
      : "An interrupted take couldn't be read on this device."}</p>}
  </section>;
}
