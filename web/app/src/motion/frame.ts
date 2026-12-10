import { motionPreferences, type MotionPreferences } from "./preferences.ts";
import type { SpringCoefficients } from "./spring.ts";

export type FramePhase = "write" | "read" | "reconcile" | "draw";
export interface FrameState { now: number; dt: number; slow: number }
export interface SpringOptions extends SpringCoefficients { value?: number }
export interface SpringSetOptions {
  velocity?: number;
  instant?: boolean;
  duration?: number;
  start?: number;
  clock?: "time" | "step";
}
export interface SpringHandle extends SpringCoefficients {
  readonly value: number;
  readonly velocity: number;
  readonly target: number;
  readonly settled: boolean;
  set(target: number, options?: SpringSetOptions): void;
  dispose(): void;
}
interface TimedStroke {
  from: number;
  duration: number;
  elapsed: number;
  start: number;
  clock: "time" | "step";
}
interface InternalSpring extends SpringHandle {
  value: number;
  velocity: number;
  target: number;
  timed: TimedStroke | undefined;
}
export interface FrameOptions {
  now?: () => number;
  requestFrame?: (callback: FrameRequestCallback) => number;
  cancelFrame?: (id: number) => void;
  slow?: number;
  preferences?: MotionPreferences;
}

export function createFrame(options: FrameOptions = {}) {
  const clock = options.now ?? (() => performance.now());
  const request = options.requestFrame ?? (fn => requestAnimationFrame(fn));
  const cancel = options.cancelFrame ?? (id => cancelAnimationFrame(id));
  const preferences = options.preferences ?? motionPreferences;
  const slow = Math.max(.01, options.slow || 1);
  const springs = new Map<string, InternalSpring>();
  type PhaseCallback = (state: FrameState) => void;
  const phases: Record<FramePhase, Set<PhaseCallback>> = {
    write: new Set(), read: new Set(), reconcile: new Set(), draw: new Set(),
  };
  const predicates = new Set<() => boolean>();
  let pending: number | undefined, running = false, dirty = false;
  let last: number | undefined, now = 0, stepMs = 0, disposed = false;

  function invalidate() {
    if (disposed) return;
    if (running) { dirty = true; return; }
    if (pending === undefined) pending = request(tick);
  }

  function sampleTimed(s: InternalSpring, elapsed: number) {
    const a = s.timed;
    if (!a) return;
    a.elapsed = Math.min(a.duration, Math.max(a.elapsed, elapsed));
    const t = a.elapsed / a.duration;
    const q = t * (2 - t);
    s.value = a.from + (s.target - a.from) * q;
    s.velocity = (s.target - a.from) * (2 - 2 * t) * 1000 / a.duration;
    if (t === 1) { s.value = s.target; s.velocity = 0; s.timed = undefined; }
  }

  function tick(time: number) {
    pending = undefined;
    if (disposed) return;
    running = true; dirty = false; now = time;
    const dt = Math.min(1 / 30, Math.max(0, last === undefined ? 1 / 60 : (time - last) / 1000)) / slow;
    last = time;
    stepMs = dt * 1000;
    try {
      for (const s of springs.values()) {
        if (s.timed) {
          sampleTimed(s, s.timed.clock === "step" ? s.timed.elapsed + stepMs : (time - s.timed.start) / slow);
          continue;
        }
        if (s.settled) continue;
        const count = Math.max(1, Math.ceil(dt * 600)), step = dt / count;
        for (let i = 0; i < count; i++) {
          s.velocity += (s.k * (s.target - s.value) - s.c * s.velocity) * step;
          s.value += s.velocity * step;
        }
        if (s.settled) { s.value = s.target; s.velocity = 0; }
      }
      const state = { now: time, dt, slow };
      for (const phase of Object.values(phases)) for (const fn of [...phase]) fn(state);
    } finally {
      running = false;
    }
    if (dirty || [...springs.values()].some(s => !s.settled) || [...predicates].some(fn => fn())) invalidate();
    else last = undefined;
  }

  function spring(name: string, { k, c, value = 0 }: SpringOptions): SpringHandle {
    const existing = springs.get(name);
    if (existing) return existing;
    let retired = false;
    const s: InternalSpring = {
      k, c, value, velocity: 0, target: value, timed: undefined,
      get settled() {
        if (retired) return true;
        if (this.timed) return false;
        const scale = Math.max(1, Math.abs(this.target));
        return Math.abs(this.target - this.value) < .0005 * scale && Math.abs(this.velocity) < .005 * scale;
      },
      set(target: number, { velocity, instant = false, duration = 0, start = clock(), clock: strokeClock = "time" }: SpringSetOptions = {}) {
        if (retired || disposed) return;
        instant ||= preferences.reduced;
        if (target === this.target && velocity === undefined && !instant) return;
        this.timed = undefined;
        this.target = target;
        if (velocity !== undefined) this.velocity = velocity;
        if (instant) { this.value = target; this.velocity = 0; }
        else if (duration > 0 && this.value !== target) {
          this.timed = { from: this.value, duration, elapsed: 0, start, clock: strokeClock };
          if (running) sampleTimed(this, strokeClock === "step" ? Math.min(stepMs, 1000 / 60 / slow) : Math.max(1, (now - start) / slow));
        } else if (running && !this.settled) {
          const h = Math.min(stepMs / 1000, 1 / 600);
          this.velocity += (this.k * (this.target - this.value) - this.c * this.velocity) * h;
          this.value += this.velocity * h;
        }
        invalidate();
      },
      dispose() {
        if (retired) return;
        retired = true;
        this.timed = undefined;
        this.velocity = 0;
        if (springs.get(name) === this) springs.delete(name);
      },
    };
    springs.set(name, s);
    return s;
  }

  const unsubscribe = preferences.subscribe(reduced => {
    if (reduced) for (const s of springs.values()) {
      if (!s.settled || s.value !== s.target || s.velocity !== 0) s.set(s.target, { instant: true });
    }
  });

  return {
    slow,
    get now() { return now; },
    spring,
    on(phase: FramePhase, fn: PhaseCallback) {
      phases[phase].add(fn); invalidate();
      return () => { phases[phase].delete(fn); };
    },
    invalidate,
    keepAlive(fn: () => boolean) {
      predicates.add(fn); invalidate();
      return () => { predicates.delete(fn); };
    },
    flush() {
      if (disposed) return;
      if (running) { invalidate(); return; }
      if (pending !== undefined) { cancel(pending); pending = undefined; }
      tick(clock());
    },
    dispose() {
      disposed = true;
      if (pending !== undefined) cancel(pending);
      pending = undefined;
      unsubscribe();
      for (const s of springs.values()) s.dispose();
      for (const phase of Object.values(phases)) phase.clear();
      predicates.clear();
    },
  };
}

export const frame = createFrame({
  slow: typeof location !== "undefined" ? Number(new URLSearchParams(location.search).get("slow")) : 1,
});

export function flushFrame() { frame.flush(); }

if (typeof document !== "undefined" && typeof window !== "undefined" && typeof ResizeObserver !== "undefined") {
  const selector = "[data-surface], [data-part]";
  for (const event of ["transitionrun", "animationstart"]) document.addEventListener(event, frame.invalidate, true);
  window.addEventListener("resize", frame.invalidate);
  for (const event of ["resize", "scroll"]) window.visualViewport?.addEventListener(event, frame.invalidate);
  document.fonts?.addEventListener("loadingdone", frame.invalidate);
  const observed = new Set<Element>();
  const ro = new ResizeObserver(frame.invalidate);
  function observe() {
    for (const el of observed) if (!el.isConnected) { ro.unobserve(el); observed.delete(el); }
    for (const el of [document.documentElement, ...document.querySelectorAll("#app, " + selector)]) {
      if (!observed.has(el)) { observed.add(el); ro.observe(el); }
    }
  }
  observe();
  new MutationObserver(records => {
    if (records.some(r => [...r.addedNodes, ...r.removedNodes].some(n =>
      n instanceof Element && (n.matches("#app, " + selector) || n.querySelector("#app, " + selector))))) {
      observe(); frame.invalidate();
    }
  }).observe(document.documentElement, { childList: true, subtree: true });
  frame.keepAlive(() => (document.querySelector("#app")?.getAnimations({ subtree: true }) ?? []).some(a => {
    const target = a.effect instanceof KeyframeEffect ? a.effect.target : null;
    return a.playState === "running" && target instanceof Element &&
      (target.matches(selector) || !!target.querySelector(selector));
  }));
}
