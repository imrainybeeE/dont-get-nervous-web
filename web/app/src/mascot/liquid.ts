import "./mascot.css";
import { frame } from "../motion/frame.ts";
import { motionPreferences } from "../motion/preferences.ts";
import { takeLiquidSurface, type LiquidSurface } from "./surface.ts";
import type { TakeReaction } from "./reactions.ts";
import { LiquidSim, MAX_DROPS, MAX_RIPPLES, type LiquidRole, type LiquidState, type SimEvent } from "./sim.ts";

export type { LiquidRole, LiquidState };
export type LiquidMode = "webgl" | "still" | "fallback";
export interface LiquidTheme {
  /** The liquid's hue. Defaults to `--accent`; lightness and saturation are normalised per scheme. */
  color?: string;
  /** Defaults to `data-scheme` on <html>. */
  scheme?: "light" | "dark";
  /** What shows through and under it. Defaults to the nearest opaque background, then `--desk`. */
  surface?: string;
}
export interface LiquidOptions {
  state?: LiquidState;
  /** The judge's face holds still and attentive; the coach is curious and playful. */
  role?: LiquidRole;
  theme?: LiquidTheme;
  /** How far the canvas spreads past the element, as a multiple of its size, so droplets can fly. */
  overflow?: number;
  forceFallback?: boolean;
  forceStill?: boolean;
  /** A mounted, empty live region outside the visual host, when owned by a React Buddy. */
  statusRegion?: HTMLElement;
}
export interface LiquidHandle {
  readonly element: HTMLElement;
  readonly mode: LiquidMode;
  readonly state: LiquidState;
  setState(state: LiquidState): void;
  /** Voice level 0..1 while listening (the student) or speaking (the reply); without it the liquid keeps its own rhythm. */
  setLevel(level: number): void;
  setTheme(theme: LiquidTheme): void;
  setRole(role: LiquidRole): void;
  setVisible(visible: boolean): void;
  /** The squish and splash a tap gives, without a pointer. */
  poke(): void;
  /** After a take: a happy squish for a clean run, jitters for a stumble, a poke's squish for anything in between. */
  /** `announce: false` when another buddy on screen says the same thing (the report's, after a take). */
  react(kind: TakeReaction, announce?: boolean): void;
  /** The first-run hello on Home. */
  greet(): void;
  destroy(): void;
}

export const LIQUID_STATES: LiquidState[] = ["idle", "listening", "thinking", "speaking", "error"];
const DESCRIPTION: Record<LiquidState, string> = {
  idle: "Ready", listening: "Listening", thinking: "Thinking", speaking: "Answering", error: "Something went wrong",
};
const ACKNOWLEDGEMENT = {
  greet: "Hi! Ready when you are.",
  clean: "Nice run.",
  stumble: "Good effort. Try that part again.",
  wobble: "Getting there. Keep going.",
  poke: "I'm here.",
};
type BuddyEvent = keyof typeof ACKNOWLEDGEMENT;
/** The judge reacts to an answer, not a take: it says the verdict its sheet shows. */
const JUDGE_ACKNOWLEDGEMENT: typeof ACKNOWLEDGEMENT = { ...ACKNOWLEDGEMENT, clean: "Strong answer.", stumble: "Missed it.", wobble: "Partly there." };
/** Half the element's width in world units (the body's radius is 1). */
const BUTTON_HALF = 1.25;

// --- Colour

const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
function parseColor(css: string | undefined): number[] | undefined {
  if (!css) return;
  const opaque = opaqueRgb(css.trim());
  if (opaque) return opaque.map(c => c / 255);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return;
  ctx.fillStyle = css;
  ctx.fillRect(0, 0, 1, 1);
  const data = ctx.getImageData(0, 0, 1, 1).data;
  if (!data[3]) return;
  return Array.from(data).slice(0, 3).map(c => c / 255);
}
/** Opaque hex and integer rgb() read the same bytes a canvas would, without creating one (a canvas costs Home's first frame). */
function opaqueRgb(css: string): number[] | undefined {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(css)?.[1];
  if (hex) return (hex.length === 3 ? [...hex].map(d => d + d) : [hex.slice(0, 2), hex.slice(2, 4), hex.slice(4)]).map(d => parseInt(d, 16));
  const rgb = /^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})\s*(?:[,/]\s*1\s*)?\)$/.exec(css);
  const channels = rgb?.slice(1, 4).map(Number);
  return channels?.every(c => c <= 255) ? channels : undefined;
}
function rgbToHsl([r = 0, g = 0, b = 0]: number[]): [number, number, number] {
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l];
}
function hslToRgb(h: number, s: number, l: number): number[] {
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const f = (t: number) => {
    t = (t + 1) % 1;
    return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p;
  };
  return [f(h + 1 / 3), f(h), f(h - 1 / 3)];
}
/** The accent's hue at a lightness and saturation that read as liquid on this scheme: a deep light-scheme accent
 * would make a near-black drop, a neon dark-scheme accent a glowing one. A black or white accent (Mono) gives clear
 * glass, since a mid lightness would read as murky grey. sRGB 0..1. */
export function liquidColor(accent: number[], dark: boolean, desat = 0): number[] {
  const [h, s0, l0] = rgbToHsl(accent);
  if (s0 < 0.08) return hslToRgb(h, 0, 0.97);
  const sat = clamp(s0, 0.42, dark ? 0.6 : 0.66) * (1 - desat * 0.85);
  const light = dark ? clamp(l0, 0.44, 0.54) : clamp(l0, 0.54, 0.64);
  return hslToRgb(h, sat, light);
}
function surfaceOf(el: HTMLElement): string | undefined {
  for (let n: HTMLElement | null = el.parentElement; n; n = n.parentElement) {
    const bg = getComputedStyle(n).backgroundColor;
    const parts = bg.match(/rgba?\(([^)]+)\)/)?.[1]?.split(/[ ,/]+/).filter(Boolean).map(Number);
    if (parts && (parts.length < 4 || parts[3]! > 0.5)) return bg;
  }
  return undefined;
}

// --- Proximity: every interactive liquid hears the mouse, though only its own element gets pointer events.

const interactive = new Set<Liquid>();
let pointerReady = false;
function listenForPointer() {
  if (pointerReady) return;
  pointerReady = true;
  addEventListener("pointermove", (e: PointerEvent) => {
    if (e.pointerType === "touch") return;
    for (const l of interactive) l.hover(e.clientX, e.clientY);
  }, { passive: true });
  document.documentElement.addEventListener("pointerleave", () => interactive.forEach(l => l.leave()));
}

class Liquid implements LiquidHandle {
  readonly element: HTMLElement;
  readonly canvas: HTMLCanvasElement;
  mode: LiquidMode = "webgl";
  private sim = new LiquidSim();
  private gl: WebGL2RenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private u: Record<string, WebGLUniformLocation | null> = {};
  private stage = document.createElement("span");
  private fallback = document.createElement("span");
  private desc: HTMLSpanElement | undefined;
  private status: HTMLElement;
  private ownsStatus: boolean;
  private reactionTimer: ReturnType<typeof setTimeout> | undefined;
  private explicit: LiquidTheme;
  private overflow: number;
  private overflowOption: number | undefined;
  /** 0 from about 48 px wide up, 1 at about 30 px and below: bigger eyes, a clearer catch-light, a lighter body. */
  private small = 0;
  private forceFallback: boolean;
  private forceStill: boolean;
  private visible = true;
  private inView = true;
  private dirty = true;
  private cleanups: (() => void)[] = [];
  private colors = { tint: [0, 0, 0], light: [0, 0, 0], absorb: [0, 0, 0], shell: [0, 0, 0], dark: 0, base: [0, 0, 0] };
  private drops = new Float32Array(MAX_DROPS * 4);
  private ripP = new Float32Array(MAX_RIPPLES * 4);
  private ripW = new Float32Array(MAX_RIPPLES * 4);
  private pointerId = -1;
  private start = { x: 0, y: 0 };
  private last = { x: 0, y: 0, t: 0, vx: 0, vy: 0 };
  private flicked = false;
  private suppressClick = false;
  private burstTimer = 0;
  private burstFor: number | null = null;

  constructor(el: HTMLElement, options: LiquidOptions) {
    this.element = el;
    this.explicit = options.theme ?? {};
    this.overflowOption = options.overflow;
    this.overflow = options.overflow ?? 3;
    this.forceFallback = options.forceFallback ?? false;
    this.forceStill = options.forceStill ?? false;
    const surface = this.forceFallback ? undefined : takeLiquidSurface();
    this.canvas = surface?.canvas ?? document.createElement("canvas");
    this.sim.extent = BUTTON_HALF * this.overflow;
    this.sim.role = options.role ?? "coach";
    this.sim.setState(options.state ?? "idle");
    this.sim.onEvent = e => this.onSim(e);
    el.classList.add("liquid");
    el.dataset.state = this.sim.state;
    el.dataset.role = this.sim.role;
    this.stage.className = "liquid__stage";
    this.canvas.className = "liquid__canvas";
    this.fallback.className = "liquid__fallback";
    this.fallback.innerHTML = '<span class="liquid__eye"></span><span class="liquid__eye"></span>';
    for (const n of [this.stage, this.fallback]) n.setAttribute("aria-hidden", "true");
    this.stage.append(this.canvas);
    el.append(this.fallback, this.stage);
    // A button is the coach's control and keeps its own name; anything else is decoration beside text that says the same.
    if (el instanceof HTMLButtonElement) {
      el.classList.add("liquid--interactive");
      if (!el.getAttribute("aria-label") && !el.textContent?.trim()) el.setAttribute("aria-label", "Coach");
      this.desc = document.createElement("span");
      this.desc.className = "liquid__sr";
      this.desc.id = `liquid-${Math.random().toString(36).slice(2, 9)}`;
      this.desc.textContent = DESCRIPTION[this.sim.state];
      el.append(this.desc);
      el.setAttribute("aria-describedby", this.desc.id);
      this.listen(el);
    } else el.setAttribute("aria-hidden", "true");
    // Outside the button's name and the decorative host's aria-hidden subtree.
    this.ownsStatus = !options.statusRegion;
    this.status = options.statusRegion ?? document.createElement("span");
    this.status.className = "liquid__sr";
    this.status.setAttribute("role", "status");
    this.status.setAttribute("aria-live", "polite");
    this.status.setAttribute("aria-atomic", "true");
    if (this.ownsStatus) el.after(this.status);
    this.initGL(surface);
    this.resize();
    this.readTheme();
    this.syncMode();

    const resize = new ResizeObserver(() => this.resize());
    resize.observe(el);
    const intersection = new IntersectionObserver(entries => {
      this.inView = entries.at(-1)?.isIntersecting ?? false;
      if (this.inView) this.changed();
    }, { rootMargin: "120px" });
    intersection.observe(el);
    const theme = new MutationObserver(() => this.readTheme());
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-scheme", "data-style", "data-accent", "data-theme", "class", "style"] });
    const visibility = () => { if (!document.hidden) this.changed(); };
    document.addEventListener("visibilitychange", visibility);
    this.cleanups.push(
      () => resize.disconnect(), () => intersection.disconnect(), () => theme.disconnect(),
      () => document.removeEventListener("visibilitychange", visibility),
      motionPreferences.subscribe(() => this.syncMode()),
      frame.on("draw", ({ dt, now }) => this.draw(dt, now)),
      frame.keepAlive(() => this.canDraw() && this.mode === "webgl" && !this.sim.sleeping),
    );
  }

  get state() { return this.sim.state; }

  // --- API

  setState(state: LiquidState) {
    if (!LIQUID_STATES.includes(state)) throw new Error(`Unknown liquid state "${state}"; use ${LIQUID_STATES.join(", ")}`);
    if (state === this.state) return;
    this.sim.setState(state);
    this.element.dataset.state = state;
    if (this.desc) this.desc.textContent = DESCRIPTION[state];
    this.changed();
  }
  setLevel(level: number) { this.sim.setLevel(level, performance.now()); this.changed(); }
  setTheme(theme: LiquidTheme) { this.explicit = { ...this.explicit, ...theme }; this.readTheme(); }
  setRole(role: LiquidRole) {
    this.sim.role = role;
    this.element.dataset.role = role;
    this.changed();
  }
  setVisible(visible: boolean) {
    if (visible === this.visible) return;
    this.visible = visible;
    if (visible) this.changed();
  }
  poke() {
    this.acknowledge("poke");
    if (this.mode === "webgl") { this.sim.poke(); this.changed(); }
  }
  react(kind: TakeReaction, announce = true) {
    if (kind !== "clean" && kind !== "stumble" && kind !== "wobble") throw new Error(`Unknown reaction "${kind}"; use clean, stumble or wobble`);
    this.acknowledge(kind, announce);
    if (this.mode !== "webgl") return;
    if (kind === "wobble") this.sim.poke(); else this.sim.react(kind);
    this.changed();
  }
  greet() {
    this.acknowledge("greet");
    if (this.mode === "webgl") { this.sim.greet(); this.changed(); }
  }
  private acknowledge(event: BuddyEvent, announce = true) {
    // One new text node per event, even for consecutive identical greetings.
    // No rendering effect or state update rewrites the live region.
    if (announce) this.status.replaceChildren((this.sim.role === "judge" ? JUDGE_ACKNOWLEDGEMENT : ACKNOWLEDGEMENT)[event]);
    if (this.mode === "webgl") return;
    this.clearReaction();
    this.element.dataset.reaction = event === "stumble" ? "gentle" : "happy";
    this.changed();
    this.reactionTimer = setTimeout(() => { this.clearReaction(); this.changed(); }, 2500);
  }
  private clearReaction() {
    clearTimeout(this.reactionTimer);
    this.reactionTimer = undefined;
    delete this.element.dataset.reaction;
  }
  destroy() {
    this.visible = false;
    interactive.delete(this);
    clearTimeout(this.burstTimer);
    this.clearReaction();
    if (this.ownsStatus) this.status.remove();
    else if (this.status.textContent) this.status.replaceChildren();
    this.cleanups.forEach(fn => fn());
    this.gl?.getExtension("WEBGL_lose_context")?.loseContext();
    this.stage.remove(); this.fallback.remove(); this.desc?.remove();
    if (this.desc) this.element.removeAttribute("aria-describedby");
    this.element.classList.remove("liquid", "liquid--fallback", "liquid--interactive");
    delete this.element.dataset.mode; delete this.element.dataset.state; delete this.element.dataset.role;
  }

  // --- Input (buttons only)

  private listen(el: HTMLButtonElement) {
    listenForPointer();
    interactive.add(this);
    const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void, opts?: AddEventListenerOptions) => {
      el.addEventListener(type, fn as EventListener, opts);
      this.cleanups.push(() => el.removeEventListener(type, fn as EventListener, opts));
    };
    on("pointerdown", e => this.down(e));
    on("pointermove", e => this.move(e));
    on("pointerup", e => this.up(e));
    on("pointercancel", e => this.up(e));
    on("lostpointercapture", e => this.up(e));
    // A drag must never also open the coach.
    on("click", e => {
      if (!this.suppressClick) return;
      this.suppressClick = false;
      e.preventDefault();
      e.stopImmediatePropagation();
    }, { capture: true });
    on("keydown", e => { if ((e.key === " " || e.key === "Enter") && !e.repeat) this.keyDown(); });
    on("keyup", e => { if (e.key === " " || e.key === "Enter") this.keyUp(); });
    on("blur", () => this.keyUp());
    on("contextmenu", e => e.preventDefault());
  }

  private toWorld(x: number, y: number) {
    const r = this.element.getBoundingClientRect();
    const per = r.width / 2 / BUTTON_HALF || 1;
    return { x: (x - (r.left + r.width / 2)) / per, y: -(y - (r.top + r.height / 2)) / per };
  }

  hover(x: number, y: number) {
    if (this.mode !== "webgl" || !this.canDraw()) return;
    const w = this.toWorld(x, y);
    if (Math.hypot(w.x, w.y) > this.sim.extent * 1.4) { this.sim.leave(); return; }
    this.sim.hover(w.x, w.y);
    this.changed();
  }
  leave() { this.sim.leave(); }

  private down(e: PointerEvent) {
    if (e.button !== 0 || this.mode !== "webgl") return;
    this.pointerId = e.pointerId;
    this.element.setPointerCapture(e.pointerId);
    this.start = { x: e.clientX, y: e.clientY };
    this.last = { x: e.clientX, y: e.clientY, t: e.timeStamp, vx: 0, vy: 0 };
    const w = this.toWorld(e.clientX, e.clientY);
    this.sim.pressStart(w.x, w.y);
    this.emit("press", { pointerType: e.pointerType });
    this.changed();
  }
  private move(e: PointerEvent) {
    if (e.pointerId !== this.pointerId) return;
    const dt = Math.max(1, e.timeStamp - this.last.t) / 1000;
    this.last = { x: e.clientX, y: e.clientY, t: e.timeStamp, vx: (e.clientX - this.last.x) / dt, vy: (e.clientY - this.last.y) / dt };
    const was = this.sim.dragging;
    const w = this.toWorld(e.clientX, e.clientY);
    this.sim.pressMove(w.x, w.y);
    if (!was && this.sim.dragging) this.emit("dragstart", {});
    if (this.sim.dragging) this.emit("drag", { dx: e.clientX - this.start.x, dy: e.clientY - this.start.y });
  }
  private up(e: PointerEvent) {
    if (e.pointerId !== this.pointerId) return;
    this.pointerId = -1;
    const dragged = this.sim.dragging;
    this.sim.pressEnd();
    if (dragged) {
      this.suppressClick = true;
      setTimeout(() => (this.suppressClick = false), 0);
      const fresh = e.timeStamp - this.last.t < 80;
      this.emit("dragend", {
        dx: e.clientX - this.start.x, dy: e.clientY - this.start.y,
        vx: fresh ? this.last.vx : 0, vy: fresh ? this.last.vy : 0, flick: this.flicked,
      });
    }
    this.flicked = false;
    this.emit("release", { dragged });
  }
  private keyDown() {
    if (this.mode !== "webgl") return;
    this.sim.pressStart(this.sim.body.x + 0.25, this.sim.body.y + 0.3, true);
    this.emit("press", { pointerType: "keyboard" });
    this.changed();
  }
  private keyUp() { if (this.pointerId === -1) this.sim.pressEnd(); }
  private emit(name: string, detail: object) {
    this.element.dispatchEvent(new CustomEvent(`liquid:${name}`, { detail, bubbles: true }));
  }
  private onSim(e: SimEvent) {
    if (e.type === "merge") this.emit("merge", { size: e.size });
    else if (e.type === "flick") this.flicked = true;
    else if (e.type === "wake") this.changed();
  }

  // --- Drawing

  private canDraw() {
    return this.visible && this.inView && !document.hidden && this.element.isConnected && !this.element.closest("[inert], [hidden]");
  }
  private changed() {
    this.dirty = true;
    if (this.canDraw() && this.mode !== "fallback") frame.invalidate();
  }
  private syncMode() {
    this.mode = !this.gl ? "fallback" : this.forceStill || motionPreferences.reduced ? "still" : "webgl";
    if (this.mode === "webgl") this.clearReaction();
    this.element.dataset.mode = this.mode;
    this.element.classList.toggle("liquid--fallback", this.mode === "fallback");
    this.changed();
  }
  private resize() {
    const w = this.element.clientWidth;
    if (!w) return;
    this.small = clamp((56 - w) / 20, 0, 1);
    this.sim.eyeScale = 1 + 0.45 * this.small;
    this.sim.small = this.small;
    // A small buddy sits in a header next to text, so its droplets stay closer.
    const overflow = this.overflowOption ?? (w < 48 ? 2.4 : 3);
    this.overflow = overflow;
    this.sim.extent = BUTTON_HALF * overflow;
    this.stage.style.setProperty("--liquid-overflow", String(overflow));
    this.changed();
  }
  private readTheme() {
    const css = getComputedStyle(this.element);
    const token = (name: string) => css.getPropertyValue(name).trim() || undefined;
    const htmlScheme = document.documentElement.dataset.scheme;
    const dark = (this.explicit.scheme ?? htmlScheme) === "dark";
    this.colors.base = parseColor(this.explicit.color ?? token("--accent")) ?? [0.25, 0.75, 0.41];
    this.colors.shell = (parseColor(this.explicit.surface ?? surfaceOf(this.element)) ?? parseColor(token("--desk")) ?? [0.9, 0.91, 0.88]).map(lin);
    this.colors.dark = dark ? 1 : 0;
    this.changed();
  }
  private draw(dt: number, now: number) {
    if (!this.canDraw() || this.mode === "fallback" || (!this.dirty && (this.mode === "still" || this.sim.sleeping))) return;
    const size = Math.round(this.element.clientWidth * this.overflow * Math.min(devicePixelRatio || 1, 2));
    if (!size) return;
    if (this.canvas.width !== size || this.canvas.height !== size) this.canvas.width = this.canvas.height = size;
    if (this.mode === "still") {
      const pose = new LiquidSim();
      pose.extent = this.sim.extent;
      pose.eyeScale = this.sim.eyeScale;
      pose.role = this.sim.role;
      pose.setState(this.state);
      pose.settle(this.state === "error" ? 2 : 1.2);
      const reaction = this.element.dataset.reaction;
      if (reaction) pose.eyeMood[0] = reaction === "happy" ? 1 : 0.55;
      this.render(pose);
    } else {
      this.sim.step(dt || 1 / 60, now);
      this.render(this.sim);
      this.bookBurst();
    }
    this.dirty = false;
  }
  /** At rest the loop stops; one timer wakes it for the next blink, glance or antic. */
  private bookBurst() {
    const at = this.sim.sleeping ? this.sim.wakeAt : null;
    if (at === this.burstFor) return;
    clearTimeout(this.burstTimer);
    this.burstFor = at;
    if (at === null) return;
    this.burstTimer = window.setTimeout(() => {
      this.burstFor = null;
      if (!this.canDraw() || this.mode !== "webgl") return;
      this.sim.startBurst(performance.now());
      this.changed();
    }, Math.max(0, at - performance.now()));
  }
  private initGL(surface: LiquidSurface | undefined) {
    const gl = surface?.gl;
    if (!gl || !surface.program) return;
    if (!gl.getProgramParameter(surface.program, gl.LINK_STATUS)) {
      gl.getExtension("WEBGL_lose_context")?.loseContext();
      return;
    }
    this.program = surface.program;
    this.gl = gl;
    const names = ["uRes", "uExtent", "uTime", "uBody", "uInv", "uDeform", "uLip", "uStep", "uSag", "uModeC", "uModeS", "uWobble", "uAnchor", "uReach",
      "uDrops", "uDropN", "uRipP", "uRipW", "uRipN", "uDent", "uCym", "uCymPhase", "uEyeL", "uEyeR", "uMouth", "uEye", "uMood", "uCurrents", "uGlow",
      "uAbsorb", "uTint", "uTintLight", "uShell", "uDark", "uSmall", "uBound"];
    for (const n of names) this.u[n] = gl.getUniformLocation(this.program, n);
    const lost = (e: Event) => {
      e.preventDefault();
      this.gl = null;
      this.syncMode();
    };
    this.canvas.addEventListener("webglcontextlost", lost);
    this.cleanups.push(() => this.canvas.removeEventListener("webglcontextlost", lost));
  }

  /** Colour terms from the normalised liquid colour, desaturated when something went wrong. */
  private mixColors(desat: number) {
    const dark = this.colors.dark > 0.5;
    const c = liquidColor(this.colors.base, dark, desat).map(lin);
    // Absorption so a thick part shows the colour deep and saturated, a thin edge pale. Large, it stays clear enough to
    // read as water; small, it's lighter still so the dark eyes contrast at 28 px.
    const large = dark ? 0.72 : 0.5, small = dark ? 0.55 : 0.4;
    const density = large + (small - large) * this.small;
    this.colors.absorb = c.map(x => -Math.log(clamp(x * 1.15, 0.015, 0.97)) * density);
    this.colors.tint = c.map(x => x * 0.95);
    this.colors.light = c.map(x => Math.min(1.6, x * 1.25 + 0.18));
  }

  private render(sim: LiquidSim) {
    const gl = this.gl;
    const u = this.u;
    if (!gl || !this.program) return;
    this.mixColors(sim.desat);
    const c = this.colors;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(this.program);
    gl.uniform2f(u.uRes!, this.canvas.width, this.canvas.height);
    gl.uniform1f(u.uExtent!, sim.extent);
    gl.uniform1f(u.uTime!, sim.time);
    gl.uniform4f(u.uBody!, sim.body.x, sim.body.y, sim.body.z, sim.body.r);
    gl.uniformMatrix3fv(u.uInv!, false, sim.inverse);
    gl.uniformMatrix3fv(u.uDeform!, false, sim.deform);
    gl.uniform1f(u.uLip!, sim.lipschitz);
    // Waves and dents steepen the distance field past slope 1; shorten sphere-tracing steps to match. Ripples are
    // spread over the surface, so their slopes rarely stack: the steepest one plus a share of the rest.
    let slope = 1 + 15 * sim.cym + 2.6 * Math.abs(sim.dentDepthValue) + 4 * sim.wobble + 6 * sim.sag;
    for (let j = 0; j < 4; j++) slope += (j + 2) * Math.hypot(sim.modeC[j]!, sim.modeS[j]!);
    let steepest = 0, others = 0;
    for (const r of sim.ripples) {
      const g = r.amp * Math.exp(-r.damp * r.age) * r.k;
      others += Math.min(g, steepest);
      steepest = Math.max(steepest, g);
    }
    slope += steepest + 0.35 * others;
    gl.uniform1f(u.uStep!, Math.max(0.3, 0.88 / slope));
    gl.uniform1f(u.uSag!, sim.sag);
    gl.uniform4fv(u.uModeC!, sim.modeC);
    gl.uniform4fv(u.uModeS!, sim.modeS);
    gl.uniform1f(u.uWobble!, sim.wobble);
    gl.uniform4f(u.uAnchor!, sim.anchor.x, sim.anchor.y, sim.anchor.z, sim.anchor.r);
    gl.uniform4f(u.uReach!, sim.reach.x, sim.reach.y, sim.reach.z, sim.reach.r);
    // Bounding sphere around everything, padded for ripples and smooth-min bulges.
    let minX = sim.body.x - 1.5, maxX = sim.body.x + 1.5, minY = sim.body.y - 1.5, maxY = sim.body.y + 1.5;
    const grow = (x: number, y: number, r: number) => {
      minX = Math.min(minX, x - r); maxX = Math.max(maxX, x + r);
      minY = Math.min(minY, y - r); maxY = Math.max(maxY, y + r);
    };
    if (sim.anchor.r > 0.01) grow(sim.anchor.x, sim.anchor.y, sim.anchor.r + 0.4);
    if (sim.reach.r > 0.01) grow(sim.reach.x, sim.reach.y, sim.reach.r + 0.4);
    sim.drops.forEach((d, i) => {
      this.drops.set([d.x, d.y, d.z, d.r], i * 4);
      grow(d.x, d.y, d.r + 0.25);
    });
    gl.uniform4fv(u.uDrops!, this.drops);
    gl.uniform1i(u.uDropN!, sim.drops.length);
    sim.ripples.forEach((r, i) => {
      this.ripP.set([sim.body.x + r.x, sim.body.y + r.y, sim.body.z + r.z, r.age], i * 4);
      this.ripW.set([r.amp, r.k, r.speed, r.damp], i * 4);
    });
    gl.uniform4fv(u.uRipP!, this.ripP);
    gl.uniform4fv(u.uRipW!, this.ripW);
    gl.uniform1i(u.uRipN!, sim.ripples.length);
    gl.uniform4f(u.uDent!, sim.body.x + sim.dent.x, sim.body.y + sim.dent.y, sim.dent.z, Math.max(-0.08, sim.dentDepthValue));
    gl.uniform1f(u.uCym!, sim.cym);
    gl.uniform1f(u.uCymPhase!, sim.cymPhase);
    gl.uniform3f(u.uEyeL!, sim.eyeL.x, sim.eyeL.y, sim.eyeL.z);
    gl.uniform3f(u.uEyeR!, sim.eyeR.x, sim.eyeR.y, sim.eyeR.z);
    gl.uniform4f(u.uMouth!, sim.mouth.x, sim.mouth.y, sim.mouth.z, sim.mouthOpen);
    gl.uniform4f(u.uEye!, sim.eyeOpen, sim.eyeSize, 0, 0);
    gl.uniform4fv(u.uMood!, sim.eyeMood);
    gl.uniform1f(u.uCurrents!, sim.currents);
    gl.uniform1f(u.uGlow!, sim.glow);
    gl.uniform3fv(u.uAbsorb!, c.absorb);
    gl.uniform3fv(u.uTint!, c.tint);
    gl.uniform3fv(u.uTintLight!, c.light);
    gl.uniform3fv(u.uShell!, c.shell);
    gl.uniform1f(u.uDark!, c.dark);
    gl.uniform1f(u.uSmall!, this.small);
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
    gl.uniform4f(u.uBound!, cx, cy, 0, Math.hypot(maxX - cx, maxY - cy) + 0.1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}

/** Turns an element into the buddy. A <button> becomes the interactive coach control (it keeps its own click handling
 * and accessible name; a click that ends a drag is swallowed); anything else is decoration. */
export function createLiquid(el: HTMLElement, options: LiquidOptions = {}): LiquidHandle {
  return new Liquid(el, options);
}
