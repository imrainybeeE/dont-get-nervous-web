// Shared clock: integrate, write, measure, draw. Nothing ticks when settled.
const springs = new Map(), phases = { write: new Set(), read: new Set(), reconcile: new Set(), draw: new Set() };
const predicates = new Set();
let pending = 0, running = false, dirty = false, last = null, now = 0, stepMs = 0;
const slow = Math.max(.01, Number(new URLSearchParams(location.search).get("slow")) || 1);
function invalidate() {
  if (running) { dirty = true; return; }
  if (!pending) pending = requestAnimationFrame(tick);
}
function tick(time) {
  pending = 0; running = true; dirty = false; now = time;
  const dt = Math.min(1 / 30, Math.max(0, last === null ? 1 / 60 : (time - last) / 1000)) / slow;
  last = time;
  stepMs = dt * 1000;
  for (const s of springs.values()) {
    if (s.timed) { sampleTimed(s, s.timed.clock === "step" ? s.timed.elapsed + stepMs : (time - s.timed.start) / slow); continue; }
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
  running = false;
  if (dirty || [...springs.values()].some(s => !s.settled) || [...predicates].some(fn => fn())) invalidate();
  else last = null;
}
// Finite, non-overshooting stroke. Release still uses the physical integrator.
function sampleTimed(s, elapsed) {
  const a = s.timed;
  a.elapsed = Math.min(a.duration, Math.max(a.elapsed, elapsed));
  const t = a.elapsed / a.duration;
  const q = t * (2 - t);
  s.value = a.from + (s.target - a.from) * q;
  s.velocity = (s.target - a.from) * (2 - 2 * t) * 1000 / a.duration;
  if (t === 1) { s.value = s.target; s.velocity = 0; s.timed = null; }
}
export const frame = {
  slow, get now() { return now; },
  spring(name, { k, c, value = 0 }) {
    if (springs.has(name)) return springs.get(name);
    let disposed = false;
    const s = { k, c, value, velocity: 0, target: value,
      get settled() {
        if (disposed) return true;
        if (this.timed) return false;
        const scale = Math.max(1, Math.abs(this.target));
        return Math.abs(this.target - this.value) < .0005 * scale && Math.abs(this.velocity) < .005 * scale;
      },
      set(target, { velocity, instant = false, duration = 0, start = performance.now(), clock = "time" } = {}) {
        if (disposed) return;
        if (target === this.target && velocity === undefined && !instant) return;
        this.timed = null;
        this.target = target;
        if (velocity !== undefined) this.velocity = velocity;
        if (instant) { this.value = target; this.velocity = 0; }
        else if (duration > 0 && this.value !== target) {
          this.timed = {from:this.value, duration, elapsed:0, start, clock};
          // Do not count a complete frame before the input occurred. The
          // stroke is timed from input, with a small first-frame response.
          if (running) sampleTimed(this, clock === "step" ? Math.min(stepMs, 1000 / 60 / slow) : Math.max(1,(now-start)/slow));
        } else if (running && !this.settled) {
          // A release detected in the write phase responds immediately.
          const h = Math.min(stepMs / 1000, 1/600);
          this.velocity += (this.k*(this.target-this.value)-this.c*this.velocity)*h;
          this.value += this.velocity*h;
        }
        invalidate();
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        this.timed = null;
        this.velocity = 0;
        if (springs.get(name) === this) springs.delete(name);
      }
    };
    springs.set(name, s); return s;
  },
  on(phase, fn) { phases[phase].add(fn); invalidate(); return () => phases[phase].delete(fn); },
  invalidate,
  keepAlive(fn) { predicates.add(fn); invalidate(); return () => predicates.delete(fn); }
};
for (const event of ["transitionrun", "animationstart"]) document.addEventListener(event, invalidate, true);
window.addEventListener("resize", invalidate);
for (const event of ["resize", "scroll"]) window.visualViewport?.addEventListener(event, invalidate);
document.fonts?.addEventListener("loadingdone", invalidate);
const selector = "[data-surface], [data-part]";
const observed = new Set();
const ro = new ResizeObserver(invalidate);
function observe() {
  for (const el of observed) if (!el.isConnected) { ro.unobserve(el); observed.delete(el); }
  for (const el of [document.documentElement, ...document.querySelectorAll("#app, " + selector)]) {
    if (!observed.has(el)) { observed.add(el); ro.observe(el); }
  }
}
observe();
new MutationObserver(records => {
  if (records.some(r => [...r.addedNodes, ...r.removedNodes].some(n => n.nodeType === 1 && (n.matches(selector) || n.querySelector(selector))))) { observe(); invalidate(); }
}).observe(document.documentElement, { childList: true, subtree: true });
frame.keepAlive(() => (document.querySelector("#app")?.getAnimations({ subtree: true }) || []).some(a =>
  a.playState === "running" && a.effect?.target instanceof Element &&
  (a.effect.target.matches(selector) || a.effect.target.querySelector(selector))));

// View transitions freeze ordinary animation frames while taking the new snapshot.
// Flush the same phases synchronously inside their update callback; never start
// a separate render loop or advance the coordinator twice for one pending frame.
export function flushFrame() {
  if (running) { invalidate(); return; }
  if (pending) { cancelAnimationFrame(pending); pending = 0; }
  tick(performance.now());
}
