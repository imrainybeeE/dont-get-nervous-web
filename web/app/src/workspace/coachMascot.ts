import { createLiquid, type LiquidState } from "../mascot/liquid.ts";
import type { TakeReaction } from "../mascot/reactions.ts";
import { nextVerb } from "./spinnerVerbs.ts";
import { motionPreferences } from "../motion/preferences.ts";

/** One controller-owned lifetime, independent of the reply provider. */
export function createCoachMascot(coach: HTMLElement, announce: (text: string) => void) {
  const header = coach.querySelector<HTMLElement>(".coach-mascot")!;
  const row = coach.querySelector<HTMLElement>(".coach-thinking")!;
  const bead = row.querySelector<HTMLElement>(".thinking-mascot")!;
  const verb = row.querySelector<HTMLElement>(".thinking-verb")!;
  const main = createLiquid(header);
  let thinking: ReturnType<typeof createLiquid> | undefined;
  let state: LiquidState = "idle";
  let previous: string | undefined;
  let interval: ReturnType<typeof setInterval> | undefined;
  let animations: Animation[] = [];
  let announced = false;
  const isOpen = () => !coach.closest("[inert]") && !document.hidden;
  function cancelFade() {
    animations.forEach(a => a.cancel());
    animations = [];
    verb.querySelector(".thinking-ghost")?.remove();
  }
  function changeVerb() {
    cancelFade();
    const old = verb.textContent;
    previous = nextVerb(previous);
    const current = document.createElement("span");
    current.textContent = previous + "…";
    verb.replaceChildren(current);
    // A verb that has left the document computes no style, so there is no duration to fade with.
    const timing = getComputedStyle(verb).getPropertyValue("--duration-quick").trim();
    const duration = parseFloat(timing) * (timing.endsWith("ms") ? 1 : 1000);
    if (!motionPreferences.reduced && old && duration >= 0) {
      const ghost = document.createElement("span");
      ghost.className = "thinking-ghost";
      ghost.textContent = old;
      verb.append(ghost);
      animations = [
        ghost.animate([{opacity: 1}, {opacity: 0}], {duration}),
        current.animate([{opacity: 0}, {opacity: 1}], {duration}),
      ];
      void Promise.allSettled(animations.map(a => a.finished)).then(() => ghost.remove());
    }
  }
  function sync() {
    const visible = isOpen();
    main.setVisible(visible);
    const show = visible && state === "thinking";
    row.hidden = !show;
    if (show && !thinking) {
      thinking = createLiquid(bead, {state: "thinking"});
      changeVerb();
      interval = setInterval(changeVerb, 1800);
      if (!announced) { announce("Coach is thinking"); announced = true; }
      row.scrollIntoView({block: "nearest"});
    } else if (!show && thinking) {
      thinking.destroy(); thinking = undefined;
      clearInterval(interval); interval = undefined;
      cancelFade();
      verb.textContent = "";
    }
  }
  const observer = new MutationObserver(sync);
  observer.observe(coach, {attributes: true, attributeFilter: ["inert"]});
  const app = coach.closest("#app");
  if (app) observer.observe(app, {attributes: true, attributeFilter: ["inert"]});
  document.addEventListener("visibilitychange", sync);
  const unsubscribe = motionPreferences.subscribe(reduced => {
    if (reduced) cancelFade();
  });
  // The header buddy is a button: tapping it (not a drag) pokes it and puts you in the message box.
  const message = () => { main.poke(); coach.querySelector<HTMLInputElement>("#composer input")?.focus({preventScroll: true}); };
  header.addEventListener("click", message);
  // A take's reaction plays on the header buddy; with the coach closed it waits up to 10 s for the coach to open.
  let pendingReaction: { reaction: TakeReaction; until: number } | undefined;
  // The report's own buddy says the reaction; this one only shows it.
  const play = (reaction: TakeReaction) => main.react(reaction, false);
  const playPending = () => {
    if (!pendingReaction || !isOpen()) return;
    const { reaction, until } = pendingReaction; pendingReaction = undefined;
    if (performance.now() <= until) play(reaction);
  };
  const reactionObserver = new MutationObserver(playPending);
  reactionObserver.observe(coach, {attributes: true, attributeFilter: ["inert"]});
  sync();
  return {
    react(reaction: TakeReaction) {
      if (isOpen()) play(reaction);
      else pendingReaction = { reaction, until: performance.now() + 10000 };
    },
    get state() { return state; },
    /** A reply chunk arrived: the buddy mouths it. This is activity, so a long reply keeps it moving. */
    speak(level: number) { if (state === "speaking") main.setLevel(level); },
    setState(next: LiquidState) {
      if (next === state) return;
      state = next;
      if (next === "thinking") announced = false;
      main.setState(next);
      sync();
    },
    destroy() {
      header.removeEventListener("click", message); reactionObserver.disconnect();
      observer.disconnect(); unsubscribe();
      document.removeEventListener("visibilitychange", sync);
      clearInterval(interval); cancelFade();
      thinking?.destroy(); main.destroy();
      row.hidden = true; verb.textContent = "";
    },
  };
}
