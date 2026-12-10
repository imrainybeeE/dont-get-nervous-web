import { useLayoutEffect, useState, type RefObject } from "react";
import { motionPreferences } from "../motion/preferences.ts";
import { EXIT, FADE } from "../motion/presence.ts";
import { MOTION, sampleSpring } from "../motion/spring.ts";

// The workspace's menu motion (workspace/controller.ts), for Home's React menus.
const MENU = sampleSpring(MOTION.menu);
const MENU_IN = [{ opacity: 0, transform: "translateY(-6px) scale(0.86)" }, { opacity: 1, offset: .3 }, { opacity: 1, transform: "none" }];
const MENU_OUT = [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "scale(0.92)" }];

/** Opens a menu as the workspace's open: it rises and grows out of `origin` on the menu spring. Calm or reduced
 * motion fades it in. */
export function openMenu(menu: HTMLElement, origin: string) {
  menu.getAnimations().forEach(animation => animation.cancel());
  menu.style.transformOrigin = origin;
  if (motionPreferences.reduced) menu.animate([{ opacity: 0 }, { opacity: 1 }], FADE);
  else menu.animate(MENU_IN, MENU);
}

/** Where a menu at `menu` (its box once placed) should grow from: the point it opened from, on the edge nearest it. */
export function menuOrigin(menu: { left: number; top: number; width: number; height: number }, x: number, y: number) {
  const left = Math.max(0, Math.min(menu.width, x - menu.left));
  return `${left}px ${y > menu.top + menu.height / 2 ? "bottom" : "top"}`;
}

/** Whether to draw a menu: while open, and for its short fade after it closes (drawn inert meanwhile). */
export function useMenuExit(open: boolean, menu: RefObject<HTMLElement | null>): boolean {
  const [was, setWas] = useState(open);
  const [leaving, setLeaving] = useState(false);
  if (was !== open) { setWas(open); setLeaving(!open); }
  useLayoutEffect(() => {
    const element = menu.current;
    if (!leaving) return;
    if (!element) { setLeaving(false); return; }
    const style = getComputedStyle(element), moving = element.getAnimations().length > 0;
    const from = { opacity: moving ? style.opacity : "1", transform: moving ? style.transform : "none" };
    element.getAnimations().forEach(animation => animation.cancel());
    const animation = motionPreferences.reduced
      ? element.animate([{ opacity: from.opacity }, { opacity: 0 }], { ...FADE, fill: "forwards" })
      : element.animate([from, MENU_OUT[1]!], { ...EXIT, fill: "forwards" });
    animation.finished.then(() => setLeaving(false), () => undefined);
    return () => animation.cancel();
  }, [leaving, menu]);
  return open || leaving;
}
