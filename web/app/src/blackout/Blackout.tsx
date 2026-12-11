import "@fontsource-variable/lexend";
import "./Blackout.css";
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import type { RehearsalSession } from "../../../src/Rehearsal/index.ts";
import { useObservable } from "../backend/useObservable.ts";
import { rehearsalErrorMessage } from "../data/messages.ts";
import { outcomeOf, reachedEnd, type BlackoutOutcome } from "./lineModel.ts";
import { calm, LineView } from "./lineView.ts";
import { Sparks } from "./sparks.ts";

export type { BlackoutOutcome, SheetMark } from "./lineModel.ts";

export interface BlackoutProps {
  /** A take that has not started yet: Blackout starts it once the room is dark. Pass a new one after `onStartOver`. */
  session: RehearsalSession;
  /** The take is over and the light is coming back up: save the result and mark the sheet now. Not called when no
   *  take happened (left during the dim, or straight after Start over). */
  onFinish: (outcome: BlackoutOutcome) => void;
  /** The light is starting to return; recover the workspace in parallel with the overlay fade. */
  onRecoverStart?: () => void;
  /** The light is fully back; unmount Blackout. Focus returns to what had it before, unless this moves it. */
  onExit: () => void;
  /** Shows "Start over" (and R). Blackout has discarded the current take; pass a fresh session. */
  onStartOver?: () => void;
  /** The browser can only recognise speech online: remember the student's yes. Blackout then starts the take. */
  onAllowSpeech?: () => Promise<void>;
  /** The student said no to online speech: remembered, as in Rehearse. */
  onDenySpeech?: () => Promise<void>;
  /** The light page behind: it sinks back slightly and is made inert while Blackout is up. */
  recede?: HTMLElement | null;
  /** Sparks where clean words land and misses hit. */
  sparks?: boolean;
}

type Stage = "dimming" | "dark" | "leaving";

const DIM_MS = 450;
/** A pause after the last word before the light comes back by itself, so its pop lands first. */
const END_BEAT_MS = 600;
const CONTROLS_MS = 2000;
const EXIT_MS = 2500;

/** The approved Blackout: the room dims to black and the speech appears one confirmed word at a time on one line. */
export function Blackout({ session, onFinish, onRecoverStart, onExit, onStartOver, onAllowSpeech, onDenySpeech, recede, sparks = true }: BlackoutProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const lineRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const caretRef = useRef<HTMLSpanElement>(null);
  const ghostRef = useRef<HTMLSpanElement>(null);
  const flashRef = useRef<HTMLDivElement>(null);
  const announceRef = useRef<HTMLParagraphElement>(null);
  const controlsRef = useRef<HTMLElement>(null);
  const exitRef = useRef<HTMLButtonElement>(null);
  const viewRef = useRef<LineView | undefined>(undefined);

  const [stage, setStage] = useState<Stage>("dimming");
  const [controlsShown, setControlsShown] = useState(false);
  const [exitShown, setExitShown] = useState(true);
  /** A pause or resume the student asked for, shown at once while the session gets there. */
  const [intent, setIntent] = useState<{ paused: boolean; from: string; session: RehearsalSession } | undefined>(undefined);
  const phase = useObservable(session, (s) => s.phase);
  const errorMessage = useObservable(session, (s) => s.errorMessage);
  const needsConsent = useObservable(session, (s) => s.needsSpeechConsent);

  // Handlers run from timers, subscriptions and window listeners; they read the latest props and state from here.
  const live = useRef({ session, onFinish, onRecoverStart, onExit, onStartOver, recede, stage, phase });
  useLayoutEffect(() => { live.current = { session, onFinish, onRecoverStart, onExit, onStartOver, recede, stage, phase }; });
  const leaving = useRef(false);
  const restarting = useRef(false);
  const take = useRef<{ ended: boolean } | undefined>(undefined);
  const controlsTimer = useRef(0);
  const exitTimer = useRef(0);
  const reportTimer = useRef(0);
  const entryMoves = useRef<Animation[]>([]);
  const riseMoves = useRef<Animation[]>([]);
  /** Gives the light page back its focusability, so `onExit` can move focus into it. */
  const release = useRef(() => {});
  const opener = useRef<HTMLElement | undefined>(undefined);
  /** The animations Blackout puts on the light page, the only ones it may cancel there. */
  const lightMoves = useRef<Animation[]>([]);

  const say = (text: string) => { if (announceRef.current) announceRef.current.textContent = text; };

  const leave = async (natural: boolean) => {
    if (leaving.current) return;
    leaving.current = true;
    const { session: current, recede: light } = live.current;
    // Nothing to report when the take never started (left during the dim) or was just thrown away by Start over.
    const report = current.phase !== "ready" && !restarting.current;
    setControlsShown(false);
    clearTimeout(controlsTimer.current);
    setExitShown(false);
    clearTimeout(exitTimer.current);
    rootRef.current?.focus({ preventScroll: true });
    // The line keeps drawing while the session settles its last words, so the sheet never shows a verdict the line didn't.
    const result = await current.finish().catch(() => undefined);
    if (natural) viewRef.current?.flushHolds();
    if (take.current) take.current.ended = true;
    setStage("leaving");
    if (natural && !calm()) await wait(700);
    const reduce = calm();
    const root = rootRef.current, line = lineRef.current;
    if (!root || !line) return;
    // An early exit must fade from the actual entry opacity, never flash to black first.
    const opacity = getComputedStyle(root).opacity, lineOpacity = getComputedStyle(line).opacity;
    for (const animation of entryMoves.current.splice(0)) animation.cancel();
    root.style.opacity = opacity;
    line.style.opacity = lineOpacity;
    const lineOut = line.animate([{ opacity: lineOpacity }, { opacity: 0 }], { duration: reduce ? 120 : 220, easing: "ease-in", fill: "forwards" });
    const rise = root.animate([{ opacity }, { opacity: 0 }],
      { duration: reduce ? 200 : 650, delay: reduce ? 0 : 120, easing: "cubic-bezier(.3,0,.2,1)", fill: "forwards" });
    riseMoves.current.push(lineOut, rise);
    if (light && !reduce) {
      const transform = getComputedStyle(light).transform;
      lightMoves.current.push(light.animate([{ transform }, { transform: "scale(1)" }], { duration: 650, delay: 120, easing: "cubic-bezier(.2,.7,.2,1)", fill: "forwards" }));
    }
    live.current.onRecoverStart?.();
    const outcome = result && report ? outcomeOf(current.tokens, result) : undefined;
    let reported = false;
    const publish = () => {
      if (reported || !outcome || !rootRef.current) return;
      reported = true;
      live.current.onFinish(outcome);
    };
    if (outcome) reportTimer.current = window.setTimeout(publish, reduce ? 0 : 520);
    await rise.finished.catch(() => undefined);
    if (!rootRef.current) return;
    // A live switch to calm motion can finish the fade before the sheet-mark timer.
    clearTimeout(reportTimer.current);
    publish();
    release.current();
    if (opener.current?.isConnected && !opener.current.closest("[inert]")) opener.current.focus({ preventScroll: true });
    live.current.onExit();
  };

  const startOver = async () => {
    const { onStartOver: restart, session: current, stage: now } = live.current;
    if (!restart || now !== "dark" || restarting.current || leaving.current) return;
    restarting.current = true;
    if (take.current) take.current.ended = true;
    viewRef.current?.end();
    void current.finish().catch(() => undefined);
    say("Starting over");
    await viewRef.current?.fadeOut();
    if (!leaving.current && rootRef.current) restart();
  };

  const togglePause = () => {
    const { session: current, stage: now } = live.current;
    if (now !== "dark") return;
    const at = current.phase;
    const settle = () => setIntent(undefined);
    if (at === "paused") { setIntent({ paused: false, from: at, session: current }); say("Listening"); void current.resume().finally(settle); }
    else if (at === "listening") { setIntent({ paused: true, from: at, session: current }); say("Paused"); void current.pause().finally(settle); }
    else if (at === "ready" && current.errorMessage) void current.start();
  };

  const showControls = () => {
    if (live.current.stage !== "dark" || leaving.current) return;
    setControlsShown(true);
    clearTimeout(controlsTimer.current);
    controlsTimer.current = window.setTimeout(() => setControlsShown(false), CONTROLS_MS);
  };

  const hideExitLater = () => {
    clearTimeout(exitTimer.current);
    if (!leaving.current) exitTimer.current = window.setTimeout(() => {
      if (document.activeElement !== exitRef.current) setExitShown(false);
    }, EXIT_MS);
  };
  const showExit = () => {
    if (leaving.current) return;
    setExitShown(true);
    clearTimeout(exitTimer.current);
    if (document.activeElement !== exitRef.current) hideExitLater();
  };

  // The room dims, then the line fades in. The line view and the sparks live as long as Blackout does.
  useEffect(() => {
    const root = rootRef.current!, line = lineRef.current!;
    const canvas = canvasRef.current;
    const sparkLayer = canvas ? new Sparks(canvas) : undefined;
    sparkLayer?.resize();
    const view = new LineView({
      root, stage: stageRef.current!, line, track: trackRef.current!, caret: caretRef.current!, ghost: ghostRef.current!,
      flash: flashRef.current!, announce: announceRef.current!,
    }, sparkLayer);
    viewRef.current = view;
    view.reset();
    const active = document.activeElement;
    const returnFocus = active instanceof HTMLElement && active !== document.body ? active : undefined;
    opener.current = returnFocus;
    root.focus({ preventScroll: true });
    showExit();
    const light = live.current.recede;
    const wasInert = light?.inert ?? false;
    if (light) light.inert = true;
    release.current = () => { if (light) light.inert = wasInert; };

    const reduce = calm();
    const dim = reduce ? 160 : DIM_MS;
    entryMoves.current = [
      line.animate([{ opacity: 0 }, { opacity: 0 }], { duration: dim }),
      root.animate([{ opacity: 0 }, { opacity: 1 }], { duration: dim, easing: "cubic-bezier(.45,0,.25,1)" }),
    ];
    if (light && !reduce) {
      light.classList.add("blackout-recede");
      lightMoves.current.push(light.animate([{ transform: "scale(1)" }, { transform: "scale(0.97)" }], { duration: dim, easing: "cubic-bezier(.45,0,.25,1)", fill: "forwards" }));
    }
    const timer = window.setTimeout(() => {
      if (leaving.current) return;
      setStage("dark");
      entryMoves.current.push(line.animate([{ opacity: 0 }, { opacity: 1 }], { duration: calm() ? 120 : 200, easing: "ease-out" }));
    }, dim);
    const onResize = () => view.resize();
    window.addEventListener("resize", onResize);
    const media = matchMedia("(prefers-reduced-motion: reduce)");
    const motionChanged = () => {
      view.motionChanged();
      if (calm()) {
        for (const animation of lightMoves.current.splice(0)) animation.cancel();
        // Shorten a fade already in progress without canceling its completion promise.
        for (const animation of riseMoves.current) {
          if (animation.playState === "running") animation.playbackRate = 4;
        }
      }
    };
    const motionObserver = new MutationObserver(motionChanged);
    motionObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-motion"] });
    media.addEventListener("change", motionChanged);
    const trapFocus = (event: FocusEvent) => {
      if (!leaving.current && event.target instanceof Node && !root.contains(event.target)) exitRef.current?.focus({ preventScroll: true });
    };
    document.addEventListener("focusin", trapFocus, true);
    return () => {
      clearTimeout(timer);
      clearTimeout(controlsTimer.current);
      clearTimeout(exitTimer.current);
      clearTimeout(reportTimer.current);
      window.removeEventListener("resize", onResize);
      document.removeEventListener("focusin", trapFocus, true);
      media.removeEventListener("change", motionChanged);
      motionObserver.disconnect();
      for (const animation of [...entryMoves.current.splice(0), ...riseMoves.current.splice(0)]) animation.cancel();
      view.dispose();
      viewRef.current = undefined;
      if (light) {
        for (const animation of lightMoves.current.splice(0)) animation.cancel();
        light.classList.remove("blackout-recede");
      }
      release.current();
      if (!leaving.current && returnFocus?.isConnected && !returnFocus.closest("[inert]")) returnFocus.focus({ preventScroll: true });
    };
  }, []);

  // Each session is one take: Blackout draws it and starts it once the room is dark.
  const dark = stage === "dark";
  useEffect(() => {
    const view = viewRef.current;
    if (!dark || !view) return;
    const current = { ended: false };
    take.current = current;
    view.begin(session);
    if (restarting.current) view.fadeIn();
    restarting.current = false;
    let endTimer = 0;
    const onChange = () => {
      if (current.ended) return;
      view.sync();
      if (session.phase === "finished") { void leave(true); return; }
      const over = () => session.phase === "listening" && reachedEnd(session);
      if (!over()) { clearTimeout(endTimer); endTimer = 0; }
      else if (!endTimer) endTimer = window.setTimeout(() => { if (!current.ended && over()) void leave(true); }, END_BEAT_MS);
    };
    const unsubscribe = session.subscribe(onChange);
    onChange();
    void session.start();
    return () => {
      current.ended = true;
      clearTimeout(endTimer);
      unsubscribe();
      view.end();
      // A take Blackout started ends with it: replaced, left or unmounted. Finishing twice returns the same result.
      void session.finish().catch(() => undefined);
    };
  }, [session, dark]);

  // Keys belong to Blackout while it is up: nothing underneath reacts to them.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      event.stopPropagation();
      const key = event.key.toLowerCase();
      const onButton = document.activeElement instanceof HTMLButtonElement;
      if (key === "escape") { event.preventDefault(); void leave(false); }
      else if (key === "tab") {
        event.preventDefault();
        if (leaving.current) return;
        const buttons = [...(rootRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
        const at = buttons.findIndex(button => button === document.activeElement);
        const next = at < 0 ? 0 : (at + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length;
        buttons[next]?.focus({ preventScroll: true });
      }
      else if ((key === " " && !onButton) || key === "h") { event.preventDefault(); if (live.current.stage === "dark") viewRef.current?.peek(); }
      else if (key === "p") togglePause();
      else if (key === "r") void startOver();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const paused = intent && intent.session === session && intent.from === phase ? intent.paused : phase === "paused";
  const failed = errorMessage !== undefined && phase !== "listening";
  // The session's text can be the browser's own wording; show the app's message and fix instead.
  const shownError = failed ? rehearsalErrorMessage(errorMessage) : undefined;
  // The same question as Rehearse asks, answered here with Allow or Don't allow.
  const asking = failed && needsConsent && !!onAllowSpeech;
  const status = asking ? "This browser can only recognise speech online, which may send your voice to Apple or Google. Allow it?"
    : shownError ? `${shownError.text} ${shownError.fix}` : paused ? "Paused" : undefined;
  const answer = (choose: (() => Promise<void>) | undefined) => {
    const current = live.current.session;
    void choose?.().then(() => current.start());
  };
  const pauseLabel = paused ? "Resume" : "Pause";

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (exitRef.current?.contains(event.target as Node) || leaving.current) return;
    // On touch nothing shows until the screen is touched: a first tap only brings Pause and Exit back, without a peek
    // (or a hint on the report); a tap while they show peeks, as a click does.
    const reveal = event.pointerType !== "mouse" && !controlsShown && !exitShown;
    showControls();
    if (!reveal && live.current.stage === "dark" && !controlsRef.current?.contains(event.target as Node)) viewRef.current?.peek();
  };

  return (
    <div ref={rootRef} className={`blackout bo-scene${controlsShown || failed || exitShown || paused ? "" : " idle"}${paused ? " is-paused" : ""}${failed ? " is-failed" : ""}`}
      role="dialog" aria-modal="true" aria-label="Blackout rehearsal. Press Escape or use Exit to leave." tabIndex={-1}
      onPointerMove={() => { showControls(); showExit(); }} onPointerDown={onPointerDown}
      onClick={event => { if (!exitRef.current?.contains(event.target as Node)) showExit(); }}>
      <div ref={stageRef} className="bo-stage">
        {sparks && <canvas ref={canvasRef} className="bo-sparks" aria-hidden="true" />}
        <div ref={lineRef} className="bo-line" aria-hidden="true">
          <div ref={trackRef} className="bo-track"><span ref={caretRef} className="bo-caret" /><span ref={ghostRef} className="bo-ghost" /></div>
        </div>
        {/* A question or a problem keeps its answers right under it, not at the screen's foot. */}
        {status && <div className="bo-status-group">
          <p className="bo-status" role={failed ? "alert" : undefined}>{status}</p>
          {asking ? <div className="bo-answer">
            <button type="button" onClick={() => answer(onAllowSpeech)}>Allow</button>
            {onDenySpeech && <button type="button" onClick={() => answer(onDenySpeech)}>Don't allow</button>}
          </div> : failed && <div className="bo-answer"><button type="button" onClick={togglePause}>Try again</button></div>}
        </div>}
      </div>
      <div ref={flashRef} className="bo-flash" aria-hidden="true" />
      <button ref={exitRef} type="button" className={`bo-exit${exitShown || paused ? " shown" : ""}`}
        aria-keyshortcuts="Escape" onFocus={showExit} onBlur={hideExitLater} onClick={() => void leave(false)}>Exit</button>
      {/* Paused, the way back (Resume) stays in view, however the pause came (P, a tap, the button). */}
      <nav ref={controlsRef} className={`bo-controls${controlsShown || failed || paused ? " shown" : ""}`} aria-label="Rehearsal">
        {!failed && <>
          <button type="button" aria-keyshortcuts="P" onClick={togglePause}>{pauseLabel}</button>
          {onStartOver && <button type="button" aria-keyshortcuts="R" onClick={() => void startOver()}>Start over</button>}
        </>}
      </nav>
      <p ref={announceRef} className="bo-sr" aria-live="polite" />
    </div>
  );
}

/** B opens Blackout from the sheet, unless the student is typing. */
export function useBlackoutKey(onEnter: () => void, enabled = true): void {
  const latest = useRef(onEnter);
  useLayoutEffect(() => { latest.current = onEnter; });
  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.repeat || event.key.toLowerCase() !== "b") return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
      event.preventDefault();
      latest.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled]);
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
