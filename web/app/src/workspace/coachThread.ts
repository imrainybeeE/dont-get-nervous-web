// The coach panel's motion and voice: React renders the stored thread; this animates new messages, keeps offers and
// problems in view, reads them out when the panel is closed, and moves the buddy.
import { createCoachMascot } from "./coachMascot.ts";
import { durationMs } from "../motion/duration.ts";
import type { Message } from "./types.ts";
import type { ToastActions } from "./toast.ts";
import type { TakeReaction } from "../mascot/reactions.ts";

/** What the thread looks like now: how many messages, the last one, and whether a turn is running, streaming or failed. */
export interface CoachThreadState {
  count: number;
  last?: { role: Message["role"]; text: string } | undefined;
  sending: boolean;
  streaming: boolean;
  failed: boolean;
  problem?: string | undefined;
  offers: number;
}

interface CoachThreadOptions {
  coach: HTMLElement;
  announcer: HTMLElement;
  announce(text: string): void;
  reduced(): boolean;
  /** Whether the coach panel is open, and opening it. */
  isOpen(): boolean;
  open(): void;
  sendCoach(text: string): void;
  toast(text: string, action?: ToastActions): void;
  later(run: () => void, ms?: number): unknown;
  listen<K extends keyof HTMLElementEventMap>(target: EventTarget, type: K, callback: (event: HTMLElementEventMap[K]) => void): void;
}

function query<T extends HTMLElement>(root: ParentNode, selector: string): T {
  const element = root.querySelector<T>(selector);
  if (!element) throw new Error("Missing coach element: " + selector);
  return element;
}

export function installCoachThread({ coach, announcer, announce, reduced, isOpen, open, sendCoach, toast, later, listen }: CoachThreadOptions) {
  const thread = query<HTMLElement>(document, "#thread"), composer = query<HTMLFormElement>(document, "#composer"), input = query<HTMLInputElement>(composer, "input");
  const mascot = createCoachMascot(coach, announce);
  const frames = new Set<number>();
  let busy = false;
  let shownMessages = -1;
  let shownProblem: string | undefined;
  let shownOffers = 0;
  function composerState() {
    if (busy || mascot.state === "speaking") return;
    mascot.setState(document.activeElement === input && input.value.trim() ? "listening" : "idle");
  }
  listen(input, "input", composerState);
  listen(input, "focus", composerState);
  listen(input, "blur", composerState);
  function reveal(role: Message["role"], text: string) {
    thread.scrollTo({ top: thread.scrollHeight, behavior: reduced() ? "auto" : "smooth" });
    const last = [...thread.querySelectorAll<HTMLElement>(".said-me, .said-coach")].at(-1);
    if (!reduced()) {
      const css = getComputedStyle(thread);
      const duration = durationMs(css, "--duration-spring-pop");
      last?.animate([{ opacity: 0, transform: role === "me" ? "translateY(12px)" : "translateY(6px)" }, { opacity: 1, transform: "none" }],
        { duration, easing: css.getPropertyValue("--ease-spring-pop").trim() });
    }
    if (role === "coach" && !isOpen()) announce(`Coach: ${text}`);
  }
  /** The thread changed: a message was added, a reply is streaming, or the turn ended or failed. */
  function changed({ count, last, sending, streaming, failed, problem, offers }: CoachThreadState) {
    if (shownMessages >= 0 && count > shownMessages && last) reveal(last.role, last.text);
    else if (streaming) thread.scrollTo({ top: thread.scrollHeight });
    // A new offer (an edit, again after Undo, or a drill) or a new problem waits at the end of the thread: show it.
    else if (offers > shownOffers || (problem && problem !== shownProblem)) thread.scrollTo({ top: thread.scrollHeight });
    shownOffers = offers;
    // The open thread is a live region itself; a closed panel needs a new problem read out like a reply, including AI
    // that is off on this device, which isn't a failure (no error face) but still needs the student's answer.
    // A failed reply also leaves a notice, read out like any other, with the way back to the coach.
    if (problem && problem !== shownProblem && !isOpen()) {
      if (failed && !sending) later(() => toast(problem, { label: "Open coach", run: () => { if (!isOpen()) open(); } }));
      else announce(`Coach: ${problem}`);
    }
    // The buddy can still be queuing its "thinking" announcement for the next frame; clear it after that.
    if (busy && !sending) {
      const id = requestAnimationFrame(() => { frames.delete(id); if (announcer.textContent === "Coach is thinking") announcer.textContent = ""; });
      frames.add(id);
    }
    shownProblem = problem;
    shownMessages = count;
    busy = sending;
    if (failed && !sending) mascot.setState("error");
    else if (sending) mascot.setState(streaming ? "speaking" : "thinking");
    else { if (mascot.state !== "listening") mascot.setState("idle"); composerState(); }
  }
  /** Streamed reply text arrived (its length in characters). */
  function spoke(chars: number) { mascot.speak(Math.min(1, 0.25 + chars / 60)); }
  listen(composer, "submit", e => {
    e.preventDefault();
    const text = input.value.trim(); if (!text || busy) return;
    input.value = "";
    busy = true;
    mascot.setState("thinking");
    sendCoach(text);
  });
  return {
    changed, spoke, thread,
    /** The buddy reacts to a take that just ended. */
    react(reaction: TakeReaction) { mascot.react(reaction); },
    /** Sends a message as if the student typed it (demo hooks). */
    send(text: string) { input.value = text; composer.requestSubmit(); },
    dispose() { for (const id of frames) cancelAnimationFrame(id); mascot.destroy(); },
  };
}
