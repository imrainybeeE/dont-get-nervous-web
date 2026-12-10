import { useLayoutEffect, useRef, type RefObject } from "react";
import { motionPreferences } from "../motion/preferences.ts";
import { EXIT, FADE } from "../motion/presence.ts";
import { MOTION, sampleSpring } from "../motion/spring.ts";
import { planGrid, still, type Drawn, type Place } from "./gridMotion.ts";

const GLIDE = sampleSpring(MOTION.menu);
const ENTER = sampleSpring(MOTION.pop);
// A card the student removed answers on the next frame: it fades fast at first, rather than lingering into an exit.
const GONE = { ...EXIT, easing: "cubic-bezier(0, 0, .2, 1)" };

// The grid's moving parts: cards (data-id) and other cells that change place, such as the buddy (data-cell).
const cells = (grid: HTMLElement) => [...grid.children].filter((el): el is HTMLElement =>
  el instanceof HTMLElement && (el.dataset.id !== undefined || el.dataset.cell !== undefined));
const keyOf = (el: HTMLElement) => el.dataset.id ?? "cell:" + el.dataset.cell;
const placeOf = (el: HTMLElement): Place => ({ left: el.offsetLeft, top: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight });

function drawnOf(el: HTMLElement, animation: Animation | undefined): Drawn {
  if (animation?.playState !== "running") return still;
  const style = getComputedStyle(el);
  const matrix = new DOMMatrixReadOnly(style.transform === "none" ? undefined : style.transform);
  return { x: matrix.e, y: matrix.f, scale: Math.hypot(matrix.a, matrix.b), opacity: Number(style.opacity) };
}

/** A copy of a cell fades where it last sat, beneath the cells closing over it, then removes itself. */
function leave(grid: HTMLElement, node: HTMLElement, place: Place, reduced: boolean) {
  const ghost = node.cloneNode(true) as HTMLElement;
  ghost.removeAttribute("data-id");
  ghost.removeAttribute("data-cell");
  ghost.removeAttribute("data-menu-open");
  ghost.dataset.leaving = "";
  ghost.setAttribute("aria-hidden", "true");
  ghost.inert = true;
  Object.assign(ghost.style, {
    position: "absolute", left: place.left + "px", top: place.top + "px", width: place.width + "px", height: place.height + "px",
    margin: "0", pointerEvents: "none",
  });
  grid.prepend(ghost);
  const animation = reduced
    ? ghost.animate([{ opacity: 1 }, { opacity: 0 }], FADE)
    : ghost.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "scale(.94)" }], GONE);
  animation.finished.then(() => ghost.remove(), () => ghost.remove());
}

/** After any change to the grid (a card deleted, archived, duplicated or restored, a drag passing over), each cell
 * moves from where it is drawn to where it now sits; new cells scale in and gone ones fade where they were. Places are
 * layout offsets, so a running glide never feeds back into the next one. Calm and reduced motion crossfade instead. */
export function useGridMotion(list: RefObject<HTMLElement | null>, skip: string | undefined) {
  const places = useRef(new Map<string, Place>());
  const nodes = useRef(new Map<string, HTMLElement>());
  const running = useRef(new WeakMap<HTMLElement, Animation>());
  const primed = useRef(false);
  const watched = useRef<{ grid: HTMLElement; observer: ResizeObserver }>(undefined);

  useLayoutEffect(() => {
    const grid = list.current;
    if (watched.current && watched.current.grid !== grid) { watched.current.observer.disconnect(); watched.current = undefined; }
    if (!grid) { places.current = new Map(); nodes.current = new Map(); primed.current = false; return; }
    // A resize moves cells without a change to the grid: they take their new places without gliding.
    if (!watched.current) {
      const observer = new ResizeObserver(() => { for (const el of cells(grid)) places.current.set(keyOf(el), placeOf(el)); });
      observer.observe(grid);
      watched.current = { grid, observer };
    }
    const now = new Map<string, Place>(), byKey = new Map<string, HTMLElement>();
    for (const el of cells(grid)) { now.set(keyOf(el), placeOf(el)); byKey.set(keyOf(el), el); }
    const reduced = motionPreferences.reduced;
    const steps = planGrid(places.current, now, key => {
      const el = byKey.get(key)!;
      return drawnOf(el, running.current.get(el));
    }, { primed: primed.current, skip });
    for (const step of steps) {
      if (step.kind === "leave") {
        const node = nodes.current.get(step.key);
        if (node && !node.isConnected) leave(grid, node, step.place, reduced);
        continue;
      }
      const el = byKey.get(step.key)!;
      running.current.get(el)?.cancel();
      let animation: Animation;
      if (reduced) {
        if (step.kind === "glide") leave(grid, el, step.previous, true);
        animation = el.animate([{ opacity: 0 }, { opacity: 1 }], FADE);
      }
      else if (step.kind === "enter") animation = el.animate([{ opacity: 0, transform: "scale(.92)" }, { opacity: 1, offset: .4 }, { opacity: 1, transform: "none" }], ENTER);
      else {
        const { x, y, scale, opacity } = step.from;
        animation = el.animate([{ transform: `translate(${x}px, ${y}px) scale(${scale})`, opacity }, { transform: "none", opacity: 1 }], GLIDE);
      }
      running.current.set(el, animation);
    }
    places.current = now;
    nodes.current = byKey;
    primed.current = [...byKey.values()].some(el => el.dataset.id !== undefined);
  });

  useLayoutEffect(() => () => watched.current?.observer.disconnect(), []);
}
