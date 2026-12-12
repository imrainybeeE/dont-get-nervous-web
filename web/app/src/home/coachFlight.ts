// Home's coach column opens out of the buddy: one buddy flies between its place in the column and the coach's header,
// so the WebGL liquid is never recreated, and the conversation rises in behind it.
import { motionPreferences } from "../motion/preferences.ts";
import { MOTION, sampleSpring } from "../motion/spring.ts";

const FLY = sampleSpring(MOTION.panel);
const LEAVE = { duration: 140, easing: "cubic-bezier(.4, 0, 1, 1)", fill: "forwards" } as const;
const px = (n: number) => `${n}px`;

export interface Box { left: number; top: number; width: number }

/** An element's box inside `host`, as drawn now. */
export function boxIn(element: Element, host: Element): Box {
  const r = element.getBoundingClientRect(), h = host.getBoundingClientRect();
  return { left: r.left - h.left, top: r.top - h.top, width: r.width };
}

/** Places the docked buddy over the header's slot; from `from`, it flies there. */
export function dock(buddy: HTMLElement, slot: HTMLElement, host: HTMLElement, from?: Box) {
  const to = boxIn(slot, host);
  buddy.style.left = px(to.left); buddy.style.top = px(to.top);
  if (!from || motionPreferences.reduced) return;
  buddy.animate([
    { left: px(from.left), top: px(from.top), width: px(from.width) },
    { left: px(to.left), top: px(to.top), width: px(to.width) },
  ], FLY);
}

/** The buddy, back in its place, grows there from where it sat in the header. */
export function undock(buddy: HTMLElement, host: HTMLElement, from: Box, caption?: Element | null) {
  if (motionPreferences.reduced) return;
  const to = boxIn(buddy, host);
  buddy.animate([
    { transformOrigin: "0 0", transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width})` },
    { transformOrigin: "0 0", transform: "none" },
  ], FLY);
  caption?.animate([{ opacity: 0, transform: "translateY(-6px)" }, { opacity: 1, transform: "none" }], { ...FLY, delay: 160, fill: "backwards" });
}

/** The coach's heading, close button and conversation rise in, one after another, as the buddy lands. */
export function reveal(section: Element) {
  if (motionPreferences.reduced) return;
  const parts = section.querySelectorAll(".home-coach-top > :not(.home-coach-buddy-slot), .home-coach > *");
  parts.forEach((part, i) => part.animate([{ opacity: 0, transform: "translateY(12px)" }, { opacity: 1, transform: "none" }],
    { ...FLY, delay: 80 + i * 45, fill: "backwards" }));
}

/** The conversation fades before the buddy flies home. */
export function conceal(section: Element | null | undefined): Promise<unknown> {
  if (!section || motionPreferences.reduced) return Promise.resolve();
  const parts = section.querySelectorAll(".home-coach-top > :not(.home-coach-buddy-slot), .home-coach > *");
  return Promise.all([...parts].map(part => part.animate([{ opacity: 1 }, { opacity: 0, transform: "translateY(6px)" }], LEAVE).finished));
}
