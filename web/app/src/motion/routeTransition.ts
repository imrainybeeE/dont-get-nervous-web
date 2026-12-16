import { motionPreferences } from "./preferences.ts";
import { FADE } from "./presence.ts";
import "./routeTransition.css";
import { durationMs } from "./duration.ts";

/** How the screen changes between Home and a speech: the opened card grows into the script's page ("open"), the
 * page goes back to Home ("close"), or one screen crossfades into the next ("fade"). Calm and reduced motion always
 * crossfade, briefly. Drawn by the browser's view transitions, which also covers the old screen's WebGL. */
export type RouteMotion = "open" | "close" | "fade";
export const SPEECH = "dgn-speech";

let opening: HTMLElement | undefined;
let stale: ReturnType<typeof setTimeout> | undefined;
let active: ViewTransition | undefined;
let named: HTMLElement | undefined;

function clearOpening() {
  clearTimeout(stale);
  if (opening) { opening.style.viewTransitionName = ""; delete opening.dataset.routeCard; }
  opening = undefined;
}

/** Shows a card's contents again after the page closed back into its blank surface. */
function revealCard(card: HTMLElement) {
  delete card.dataset.routeCard;
  for (const child of card.children) child.animate([{ opacity: 0 }, { opacity: 1 }], FADE);
}

/** The longest a closing page waits for Home to draw the card it returns into. */
const LANDING_WAIT = 400;
/** The morph's spring (--ease-spring-logo) is within 2% of its end at 60% of its duration; the rest is a settle the
 *  eye doesn't follow, so the card's contents come back then rather than when the transition ends. */
const LANDED = 0.6;
// The browser runs no animation frames while a transition waits for its update, so the wait polls on a timer.
const tick = () => new Promise(resolve => setTimeout(resolve, 16));

/** Marks the card about to open its speech, so the next transition grows it into the page. A mark that no navigation
 * follows clears itself: two elements with one name would cancel any later transition. */
export function markOpening(card: HTMLElement) {
  clearOpening();
  if (motionPreferences.reduced || !("startViewTransition" in document)) return;
  card.style.viewTransitionName = SPEECH;
  card.dataset.routeCard = "";
  opening = card;
  stale = setTimeout(clearOpening, 1000);
}

export const isOpening = () => !!opening;

/** Runs `update` (which must change the DOM synchronously) inside a view transition of the given kind. `landing`
 * finds, after the update, the element the speech's page returns into when closing; a Home that hasn't drawn it yet
 * gets a moment to, while the old screen holds. */
export function transitionRoute(motion: RouteMotion, update: () => void, landing?: () => HTMLElement | null | undefined) {
  active?.skipTransition();
  // A close cut short leaves its card marked; one name on two elements would cancel this transition.
  if (named) { named.style.viewTransitionName = ""; if (named.dataset.routeCard !== undefined) revealCard(named); named = undefined; }
  const root = document.documentElement;
  if (typeof document.startViewTransition !== "function" || document.visibilityState !== "visible") {
    clearOpening();
    update();
    return;
  }
  const calm = motionPreferences.reduced;
  if (calm || motion !== "open") clearOpening();
  root.dataset.routeMotion = calm ? "calm" : motion === "open" && !opening ? "fade" : motion;
  const transition = document.startViewTransition(async () => {
    update();
    if (calm || motion !== "close") return;
    const start = performance.now();
    let target = landing?.();
    while (!target && active === transition && performance.now() - start < LANDING_WAIT) {
      await tick();
      target = landing?.();
    }
    if (target && active === transition) { target.style.viewTransitionName = SPEECH; target.dataset.routeCard = ""; named = target; }
  });
  if (!calm && motion === "close") void transition.ready.then(() => {
    const spring = durationMs(getComputedStyle(root), "--duration-spring-logo") || 0;
    setTimeout(() => { if (active === transition && named?.dataset.routeCard !== undefined) revealCard(named); }, spring * LANDED);
  }, () => undefined);
  active = transition;
  // A transition skipped for a newer one rejects these; the newer one carries on.
  transition.ready.catch(() => undefined);
  transition.updateCallbackDone.catch(() => undefined);
  const done = () => {
    if (active !== transition) return;
    active = undefined;
    delete root.dataset.routeMotion;
    clearOpening();
    if (named) { named.style.viewTransitionName = ""; if (named.dataset.routeCard !== undefined) revealCard(named); }
    named = undefined;
  };
  transition.finished.then(done, done);
}
