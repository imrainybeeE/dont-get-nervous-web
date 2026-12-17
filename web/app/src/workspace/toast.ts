// The workspace's notice: one toast at a time, an earlier one whose action still has time kept above it, held while a
// hand or focus is on it, and a question a take waits on kept until it is answered.
import { MOTION, sampleSpring } from "../motion/spring.ts";
import { EXIT, type PresenceOptions } from "../motion/presence.ts";
import { noticeMs } from "../components/Toast.tsx";

/** A toast's action, such as Undo. A question can carry two (the first is the answer that goes ahead). */
export interface ToastAction { label: string; run(): void }
export type ToastActions = ToastAction | readonly ToastAction[];

const TOAST = sampleSpring(MOTION.toast);
const TOAST_IN = [{ opacity: 0, transform: "translateY(24px) scale(0.96)" }, { opacity: 1, offset: .35 }, { opacity: 1, transform: "none" }];
const TOAST_OUT = [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(16px) scale(0.98)" }];

interface ToastOptions {
  element: HTMLElement;
  view: {
    toast(text: string, action?: ToastActions): void;
    keepEarlierToast(text: string, action: ToastActions, ms: number | undefined): void;
    clearEarlierToast(): void;
  };
  present(element: HTMLElement, show: boolean, options: PresenceOptions): unknown;
  later(run: () => void, ms?: number): ReturnType<typeof setTimeout>;
  listen<K extends keyof HTMLElementEventMap>(target: EventTarget, type: K, callback: (event: HTMLElementEventMap[K]) => void): void;
  /** Focus left with nowhere to be once the toast's button is gone. */
  refocus(): void;
}

export function installToast({ element, view, present, later, listen, refocus }: ToastOptions) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // leaving: its action was pressed or it was dismissed, so a pointer still over it no longer holds it.
  let held = false, left = 0, leaving = false;
  const hide = (ms: number) => {
    clearTimeout(timer);
    timer = later(() => present(element, false, { enter: TOAST_IN, exit: TOAST_OUT, exitTiming: { duration: 200, easing: EXIT.easing } }), ms);
  };
  /** stay: a question the take waits on, shown until it is answered or the take ends. */
  let current: { text: string; action: ToastActions | undefined; endsAt: number; stay: boolean } | undefined;
  function toast(text: string, action?: ToastActions, { stay = false } = {}) {
    // A notice whose Undo (or question) still has time moves up instead of being replaced.
    const now = performance.now();
    if (current?.action && !element.hidden && (current.stay || held || current.endsAt - now > 600))
      view.keepEarlierToast(current.text, current.action, current.stay ? undefined : Math.max(3000, current.endsAt - now));
    view.toast(text, action);
    present(element, true, { enter: TOAST_IN, exit: TOAST_OUT, timing: TOAST });
    left = noticeMs(!!action);
    leaving = false;
    current = { text, action, endsAt: now + left, stay };
    if (held || stay) clearTimeout(timer); else hide(left);
  }
  /** The take a question was waiting on has ended: put the question away. */
  function dropQuestion() {
    view.clearEarlierToast();
    if (current?.stay && !element.hidden) { current = undefined; hide(0); }
  }
  // A toast stays while the pointer or focus is on it (its Undo can't run out under a hand), then gets its full time again.
  const hold = (on: boolean) => {
    if (on === held || (on && leaving)) return;
    held = on;
    if (on) clearTimeout(timer); else hide(left);
  };
  listen(element, "pointerenter", () => hold(true));
  listen(element, "pointerleave", () => hold(element.contains(document.activeElement)));
  listen(element, "focusin", () => hold(true));
  listen(element, "focusout", e => hold(e.relatedTarget instanceof Node && element.contains(e.relatedTarget) || element.matches(":hover")));
  // Its action button goes away when pressed, which doesn't reliably blur it: the toast leaves soon after, and focus
  // that had nowhere left to be goes back to the speech.
  listen(element, "click", e => {
    const target = e.target instanceof Element ? e.target : null;
    const dismissed = !!target?.closest(".toast-dismiss");
    if (dismissed || target?.closest(".toast-action")) {
      held = false; leaving = true; current = undefined; left = dismissed ? 0 : 300; hide(left);
      later(refocus, left + 50);
    }
  });
  return { toast, dropQuestion };
}
