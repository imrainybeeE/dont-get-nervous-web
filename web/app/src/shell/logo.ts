// The logo: "dgn!" opens to "don't get nervous!" on hover or keyboard focus (a width spring), and pressing
// the open logo goes Home. The host carries --logo, 0 closed to 1 open, for the letters (workspace.css) and anything
// that moves with them, such as the workspace's account circle.
import { frame } from "../motion/frame.ts";
import { MOTION } from "../motion/spring.ts";

export interface LogoOptions {
  logo: HTMLElement;
  host: HTMLElement;
  reduced(): boolean;
  /** Called as it opens or closes, before it moves; byFocus when keyboard focus opened it (Tab moves on next). */
  onChange?(open: boolean, byFocus: boolean): void;
}
export interface Logo { set(open: boolean): void; dispose(): void }

// Home and the workspace each have a logo, and a route change shows both for a moment. Springs are shared by name, so
// each logo needs its own: a shared one is retired by the screen that leaves, freezing the logo on the one that stays.
let installs = 0;

export function installLogo({ logo, host, reduced, onChange }: LogoOptions): Logo {
  const spring = frame.spring(`logo-${++installs}`, { ...MOTION.logo, value: 0 });
  const off: (() => void)[] = [frame.on("write", () => host.style.setProperty("--logo", Math.max(0, spring.value).toFixed(4)))];
  const listen = <K extends keyof HTMLElementEventMap>(target: EventTarget, type: K | string, handler: (event: HTMLElementEventMap[K]) => void, capture = false) => {
    target.addEventListener(type, handler as EventListener, capture);
    off.push(() => target.removeEventListener(type, handler as EventListener, capture));
  };
  let disposed = false;
  const measure = () => {
    if (disposed) return;
    // All reads before any write: one layout, not one per letter group.
    const groups = [...logo.querySelectorAll<HTMLElement>(".lx")];
    const widths = groups.map(x => x.firstElementChild?.scrollWidth ?? 0);
    groups.forEach((x, i) => x.style.setProperty("--w", `${widths[i]}px`));
  };
  measure();
  void document.fonts?.ready.then(measure);
  // Keyboard focus opens it as hover does (Enter then goes Home); the focus a click gives doesn't.
  let pointerInput = false;
  listen(window, "pointerdown", () => { pointerInput = true; }, true);
  listen(window, "keydown", () => { pointerInput = false; }, true);
  const set = (open: boolean, byFocus = false) => { onChange?.(open, byFocus); spring.set(open ? 1 : 0, { instant: reduced() }); };
  listen(logo, "pointerenter", (e: PointerEvent) => { if (e.pointerType === "mouse") set(true); });
  listen(logo, "pointerleave", (e: PointerEvent) => { if (e.pointerType === "mouse") set(false); });
  listen(logo, "click", (e: MouseEvent) => { e.preventDefault(); if (spring.target < 1) { set(true); return; } window.location.hash = "#/home"; });
  listen(logo, "keydown", (e: KeyboardEvent) => { if (e.key === "Escape") { set(false); logo.focus(); } });
  listen(logo, "focus", () => { if (!pointerInput) set(true, true); });
  listen(logo, "blur", () => set(false));
  listen(document, "pointerdown", (e: PointerEvent) => { if (spring.target && !logo.contains(e.target as Node)) set(false); });
  return {
    set,
    dispose() { disposed = true; for (const f of off.splice(0)) f(); spring.dispose(); },
  };
}
