import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { TakeMode } from "../../../src/RehearsalAnalysis/index.ts";
import { useBackend } from "../backend/BackendContext.tsx";
import { Button } from "../components/Button.tsx";
import { useToast } from "../components/Toast.tsx";
import { useTakes, type OpenedTake } from "../data/takes.ts";
import { fixBeside, messageForError, type StudentMessage } from "../data/messages.ts";
import type { SentencePosition } from "../data/report.ts";
import { CloseIcon } from "../icons/Icons.tsx";
import { present } from "../motion/presence.ts";
import { Evidence, TroubleSpots } from "./Evidence.tsx";
import { Playback } from "./Playback.tsx";
import { Trends } from "./Trends.tsx";
import { Buddy, type BuddyHandle } from "../mascot/Buddy.tsx";
import type { TakeReaction } from "../mascot/reactions.ts";
import "../glass/tinted.css";
import "./report.css";
import { durationMs } from "../motion/duration.ts";

export interface ReportSheetProps {
  scriptID: string;
  takeID: string;
  demo?: boolean;
  open: boolean;
  onClose(): void;
  onShowSentence?(position: SentencePosition): void;
  /** Rehearse the take again; a drill's report drills its part again (`mode` is the take's). */
  onRehearseAgain?(mode: OpenedTake["detail"]["mode"]): void;
  /** The take just ended: the buddy at the top reacts once (squish for a clean run, a wobble otherwise). */
  reaction?: TakeReaction | undefined;
  /** False when a sheet opens as the report closes (Takes again, or another sheet in its place): that sheet places focus. */
  returnFocus?: boolean;
}

type Load = { takeID: string; controller: ReturnType<typeof useTakes>["controller"]; opened?: OpenedTake; message?: StudentMessage };

const missingMessage = "This item couldn't be found.";

export function ReportSheet({ scriptID, takeID, demo = false, open, onClose, onShowSentence, onRehearseAgain, reaction, returnFocus = true }: ReportSheetProps): React.JSX.Element | null {
  const buddy = useRef<BuddyHandle>(null);
  const reacted = useRef(false);
  const backend = useBackend();
  const toast = useToast();
  const { controller, state } = useTakes(scriptID, demo);
  const [loaded, setLoaded] = useState<Load>();
  const [attempt, setAttempt] = useState(0);
  const [actionError, setActionError] = useState<StudentMessage>();
  const sheet = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const closeCallback = useRef(onClose);
  closeCallback.current = onClose;
  const giveBack = useRef(returnFocus);
  giveBack.current = returnFocus;

  useLayoutEffect(() => {
    const element = sheet.current;
    if (!element) return;
    const style = getComputedStyle(element);
    const timing = {
      duration: durationMs(style, "--duration-spring-panel"),
      easing: style.getPropertyValue("--ease-spring-panel").trim(),
    };
    present(element, open, {
      enter: [{ transform: "translateY(100%)" }, { transform: "translateY(0)" }],
      exit: [{ transform: "translateY(0)" }, { transform: "translateY(100%)" }],
      timing, exitTiming: timing,
    });
    if (open) {
      if (!element.contains(document.activeElement)) previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      close.current?.focus({ preventScroll: true });
    } else {
      if (giveBack.current && previousFocus.current?.isConnected) previousFocus.current.focus({ preventScroll: true });
      previousFocus.current = null;
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeCallback.current();
      } else if (event.key === "Tab" && sheet.current?.contains(document.activeElement)) {
        // Safari's default keyboard setting can skip buttons. The report
        // owns its reading order while focus is inside the sheet.
        const controls = Array.from(sheet.current.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled), summary, a[href], [tabindex='0']"))
          .filter(control => control.tabIndex >= 0 && control.getClientRects().length > 0);
        const index = controls.findIndex(control => control === document.activeElement);
        if (index >= 0 && controls.length) {
          event.preventDefault();
          event.stopPropagation();
          controls[(index + (event.shiftKey ? -1 : 1) + controls.length) % controls.length]?.focus();
        }
      }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [open]);

  useEffect(() => {
    if (open) {
      content.current?.scrollTo(0, 0);
      setActionError(undefined);
    }
  }, [open, controller, takeID]);

  useEffect(() => {
    if (!open || state.loading) return;
    let active = true;
    void controller.open(takeID).then(opened => {
      if (!active) return;
      const message = opened ? undefined : controller.getSnapshot().message;
      // Keep the audio controller alive across refreshes which did not change this take.
      setLoaded(old => old?.controller === controller && old.takeID === takeID && old.opened && opened
        && JSON.stringify(old.opened.evidence) === JSON.stringify(opened.evidence)
        && JSON.stringify(old.opened.detail) === JSON.stringify(opened.detail)
        ? old : { takeID, controller, opened, message });
    });
    return () => { active = false; };
  }, [open, controller, takeID, state.loading, state.rows, attempt]);

  const current = loaded?.controller === controller && loaded.takeID === takeID ? loaded : undefined;
  // Takes are numbered as in Takes: the oldest is Take 1.
  const takeNumber = (id: string) => state.rows.some(row => row.id === id) ? state.numbers.get(id) : undefined;
  const number = takeNumber(takeID);
  const opened = current?.opened;
  // The take just ended: once the sheet has risen, the buddy reacts, so the reaction is seen.
  const shown = open && !!opened;
  useEffect(() => {
    if (!shown || !reaction || reacted.current) return;
    reacted.current = true;
    const timer = setTimeout(() => buddy.current?.react(reaction), 320);
    return () => clearTimeout(timer);
  }, [shown, reaction]);
  const missing = !state.loading && (current && !opened && (!current.message || current.message.text === missingMessage)
    || current && opened && number === undefined && !state.message);
  const retry = () => {
    setActionError(undefined);
    setLoaded(undefined);
    void controller.refresh().then(() => setAttempt(value => value + 1));
  };
  const renderError = (message: StudentMessage, tryAgain: () => void) => {
    const action = message.action;
    const settings = action === "signIn" || action === "reviewAccountSwitch" || action.startsWith("openSettings.");
    const label = settings ? "Open settings" : action === "retrySync" ? "Try syncing again" : action === "refreshDocuments" ? "Refresh" : action === "dismiss" ? "Close" : "Try again";
    const perform = () => {
      if (settings) { onClose(); location.hash = "#/settings"; }
      else if (action === "dismiss") onClose();
      else if (action === "retrySync") void backend.syncNow().then(tryAgain, error => setActionError(messageForError(error)));
      else tryAgain();
    };
    return <div className="report-error" role="alert"><p>{message.text}</p>{fixBeside(message, label) && <p>{message.fix}</p>}<Button onClick={perform}>{label}</Button></div>;
  };
  const deleteTake = async () => {
    if (number === undefined) return;
    await controller.delete(takeID);
    const after = controller.getSnapshot();
    if (after.undoTakeID !== takeID) {
      if (after.message) setActionError(after.message);
      return;
    }
    toast({ message: `Deleted take ${number}`, action: { label: "Undo", onClick: () => {
      void controller.undo(takeID).then(() => {
        const message = controller.getSnapshot().message;
        if (message) { toast({ message: message.text }); return; }
        // Deleted from Takes: once Takes lists the take again, its row takes focus there, not whatever the notice left.
        let frames = 30;
        const place = () => {
          const row = document.querySelector<HTMLElement>(`.slab-sheet[aria-label="Takes"]:not([inert]) [data-take="${CSS.escape(takeID)}"]`);
          if (row) row.focus();
          else if (--frames > 0) requestAnimationFrame(place);
        };
        place();
      });
    } } });
    onClose();
  };

  return <div className="report-sheet" ref={sheet} hidden inert={!open} role="dialog" aria-label="Take report">
    <header className="report-top">
      <div><strong>{number !== undefined ? `Take ${number}` : "Take"}</strong>
        {opened && TakeMode.isBlackout(opened.detail.mode) && <span className="report-muted">Blackout</span>}
        {(opened?.demo ?? demo) && <span className="report-muted">Demo</span>}</div>
      <button type="button" ref={close} className="glass round" aria-label="Close report" onClick={onClose}><CloseIcon/></button>
    </header>
    <div className="report-scroll" ref={content}>
      <div className="report-content">
        {actionError && renderError(actionError, retry)}
        {missing ? <p>This take is no longer here.</p>
        : current?.message ? renderError(current.message, retry)
          : !opened ? <p role="status">Opening this take…</p>
          : <>
            {/* A short head (the buddy's reaction, the headline, the numbers), then the speech itself, word by word. */}
            <div className="report-head">
              <div className="report-buddy-box" aria-hidden="true"><Buddy ref={buddy} className="report-buddy" /></div>
              <Evidence evidence={opened.evidence}/>
            </div>
            <Playback opened={opened} active={open} renderError={renderError}/>
            <TroubleSpots evidence={opened.evidence} onShowSentence={onShowSentence}/>
            <Trends trends={state.trends} numberOf={takeNumber}/>
          </>}
      </div>
    </div>
    {/* Docked, as in the other sheets: a long speech's words never push the next step out of reach. */}
    {!missing && opened && <footer className="report-footer"><div>
      <Button variant="quiet" busy={state.busyTakeID === takeID} onClick={() => void deleteTake()}>Delete this take</Button>
      <Button className="glass--tint report-rehearse" onClick={() => onRehearseAgain?.(opened.detail.mode)} disabled={!onRehearseAgain}>
        {opened.detail.mode.kind === "drill" ? "Drill again" : TakeMode.isBlackout(opened.detail.mode) ? "Blackout again" : "Rehearse again"}</Button>
    </div></footer>}
  </div>;
}
