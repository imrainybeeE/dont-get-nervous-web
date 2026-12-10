import { describe, it, expect, vi } from "vitest";
import { createLiquid, type LiquidOptions } from "../src/mascot/liquid.ts";
import { frame } from "../src/motion/frame.ts";
import { LiquidSim, MAX_DROPS, MAX_RIPPLES, type LiquidState, type SimEvent } from "../src/mascot/sim.ts";
import { reactionForTake } from "../src/mascot/reactions.ts";
import { nextVerb, spinnerVerbs } from "../src/workspace/spinnerVerbs.ts";

// Node has no DOM or GPU. Drive the real liquid and shared frame scheduler against
// small host/GL doubles, observing DOM changes, scheduled frames and draw calls.
function liquidFixture(options: LiquidOptions) {
  vi.useFakeTimers();
  const draws = vi.fn();
  const gl = new Proxy({ drawArrays: draws, getExtension: () => null }, {
    get(target, key) {
      if (key in target) return Reflect.get(target, key);
      return () => true;
    },
  });
  class Element extends EventTarget {
    dataset: Record<string, string> = {};
    attrs = new Map<string, string>();
    children: Element[] = [];
    parentElement: Element | null = null;
    className = "";
    textContent = "";
    clientWidth = 112;
    isConnected = true;
    style = { setProperty() {} };
    classList = { add() {}, remove() {}, toggle() {} };
    getAttribute(name: string) { return this.attrs.get(name) ?? null; }
    setAttribute(name: string, value: string) { this.attrs.set(name, value); }
    removeAttribute(name: string) { this.attrs.delete(name); }
    append(...nodes: Element[]) {
      for (const node of nodes) { node.parentElement = this; this.children.push(node); }
    }
    after(node: Element) {
      const parent = this.parentElement!;
      node.parentElement = parent;
      parent.children.splice(parent.children.indexOf(this) + 1, 0, node);
    }
    remove() {
      if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(node => node !== this);
      this.parentElement = null;
    }
    replaceChildren = vi.fn((...nodes: string[]) => { this.textContent = nodes.join(""); });
    closest() { return null; }
    getContext(kind: string) { return kind === "webgl2" ? gl : null; }
  }
  class Button extends Element {}
  class Observer { observe() {} disconnect() {} }
  const parent = new Element(), host = new Button();
  parent.append(host);
  const request = vi.fn(() => 1);
  vi.stubGlobal("document", { createElement: () => new Element(), documentElement: new Element(), hidden: false,
    addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal("HTMLButtonElement", Button);
  vi.stubGlobal("ResizeObserver", Observer);
  vi.stubGlobal("IntersectionObserver", Observer);
  vi.stubGlobal("MutationObserver", Observer);
  vi.stubGlobal("getComputedStyle", () => ({ backgroundColor: "transparent", getPropertyValue: () => "" }));
  vi.stubGlobal("devicePixelRatio", 1);
  vi.stubGlobal("requestAnimationFrame", request);
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.stubGlobal("addEventListener", vi.fn());
  vi.stubGlobal("window", { setTimeout });
  const liquid = createLiquid(host as unknown as HTMLElement, options);
  frame.flush();
  request.mockClear();
  draws.mockClear();
  return { liquid, host, parent, request, draws, status: () => parent.children.find(node => node.getAttribute("role") === "status"),
    close() {
      liquid.destroy();
      frame.flush();
      vi.clearAllTimers();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    } };
}

describe("buddy event acknowledgement", () => {
  const events = [
    { name: "greet", run: (l: ReturnType<typeof createLiquid>) => l.greet(), pose: "happy", text: "Hi! Ready when you are." },
    { name: "clean", run: (l: ReturnType<typeof createLiquid>) => l.react("clean"), pose: "happy", text: "Nice run." },
    { name: "stumble", run: (l: ReturnType<typeof createLiquid>) => l.react("stumble"), pose: "gentle", text: "Good effort. Try that part again." },
    { name: "wobble", run: (l: ReturnType<typeof createLiquid>) => l.react("wobble"), pose: "happy", text: "Getting there. Keep going." },
    { name: "poke", run: (l: ReturnType<typeof createLiquid>) => l.poke(), pose: "happy", text: "I'm here." },
  ];
  for (const [mode, options] of [["still", { forceStill: true }], ["fallback", { forceFallback: true }]] as const) {
    // Still mode draws the jelly once in the reaction's pose and once back at rest, never a running loop; without
    // WebGL the drawn face changes with no frame at all.
    const stills = mode === "still" ? 1 : 0;
    it.each(events)(`${mode}: $name holds a static pose, announces once and returns with ${stills} draw each way`, event => {
      const f = liquidFixture(options);
      try {
        expect(f.liquid.mode).toBe(mode);
        event.run(f.liquid);
        expect(f.host.dataset.reaction).toBe(event.pose);
        expect(f.host.dataset.state).toBe("idle");
        const status = f.status();
        expect(status?.getAttribute("aria-live")).toBe("polite");
        expect(status?.textContent).toBe(event.text);
        expect(status?.replaceChildren).toHaveBeenCalledTimes(1);
        frame.flush();
        frame.flush();
        expect(f.draws).toHaveBeenCalledTimes(stills);
        f.liquid.setState("idle");
        frame.flush();
        vi.advanceTimersByTime(2499);
        expect(f.host.dataset.reaction).toBe(event.pose);
        vi.advanceTimersByTime(1);
        expect(f.host.dataset.reaction).toBeUndefined();
        frame.flush();
        frame.flush();
        expect(status?.replaceChildren).toHaveBeenCalledTimes(1);
        expect(f.draws).toHaveBeenCalledTimes(2 * stills);
        if (!stills) expect(f.request).not.toHaveBeenCalled();
      } finally { f.close(); }
    });
    it(`${mode}: a newer event gets a full hold, including repeated greetings`, () => {
      const f = liquidFixture(options);
      try {
        f.liquid.greet();
        vi.advanceTimersByTime(2000);
        f.liquid.greet();
        expect(f.status()?.replaceChildren).toHaveBeenCalledTimes(2);
        vi.advanceTimersByTime(500);
        expect(f.host.dataset.reaction).toBe("happy");
        f.liquid.react("stumble");
        vi.advanceTimersByTime(2499);
        expect(f.host.dataset.reaction).toBe("gentle");
        vi.advanceTimersByTime(1);
        expect(f.host.dataset.reaction).toBeUndefined();
        frame.flush();
        expect(f.draws).toHaveBeenCalledTimes(mode === "still" ? 1 : 0);
        if (mode !== "still") expect(f.request).not.toHaveBeenCalled();
      } finally { f.close(); }
      expect(f.status()).toBeUndefined();
    });
  }
  it.each(events)("webgl: $name still drives the simulation and announces once", event => {
    const f = liquidFixture({});
    try {
      expect(f.liquid.mode).toBe("webgl");
      event.run(f.liquid);
      expect(f.host.dataset.reaction).toBeUndefined();
      expect(f.status()?.textContent).toBe(event.text);
      expect(f.status()?.replaceChildren).toHaveBeenCalledTimes(1);
      frame.flush();
      expect(f.draws).toHaveBeenCalledTimes(1);
      expect(f.request).toHaveBeenCalled();
      expect(f.status()?.replaceChildren).toHaveBeenCalledTimes(1);
    } finally { f.close(); }
  });
});

const DT = 1 / 60;
const STATES: LiquidState[] = ["idle", "listening", "thinking", "speaking", "error"];
// This seed starts sim.time near zero, keeping unrelated idle actions out of short scenarios.
const SHORT_SEED = 1972;
const FUZZ_SEEDS = [1972, 0x12345678, 0xdeadbeef];
const EPS = 1e-7; // Float32 mode outputs can round 0.28 upward.

function lcg(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function seeded<T>(seed: number, run: () => T): T {
  const original = Math.random;
  Math.random = lcg(seed);
  try {
    return run();
  } finally {
    Math.random = original;
  }
}

function clock(sim: LiquidSim) {
  let now = 0;
  return {
    step(dt = DT) {
      now += dt * 1000;
      sim.step(dt, now);
    },
    /** Lets time pass without a frame, as when the loop is asleep. */
    wait(ms: number) { now += Math.max(0, ms); },
    get now() { return now; },
  };
}

function finiteFields(sim: LiquidSim) {
  const output = {
    body: sim.body, deform: sim.deform, inverse: sim.inverse,
    lipschitz: sim.lipschitz, modeC: sim.modeC, modeS: sim.modeS,
    anchor: sim.anchor, reach: sim.reach, drops: sim.drops,
    ripples: sim.ripples, dent: sim.dent, dentDepthValue: sim.dentDepthValue,
    eyeL: sim.eyeL, eyeR: sim.eyeR, eyeOpen: sim.eyeOpen, eyeSize: sim.eyeSize,
    wobble: sim.wobble, cym: sim.cym, cymPhase: sim.cymPhase,
    glow: sim.glow, currents: sim.currents, desat: sim.desat,
    caustic: sim.caustic, time: sim.time, stretch: sim.stretch,
  };
  const bad: string[] = [];
  function visit(value: unknown, path: string) {
    if (typeof value === "number") {
      if (!Number.isFinite(value)) bad.push(path + "=" + value);
    } else if (value !== null && typeof value === "object") {
      for (const [key, entry] of Object.entries(value)) visit(entry, path + "." + key);
    }
  }
  visit(output, "sim");
  return bad;
}

function magnitude(sim: LiquidSim) {
  return Math.hypot(sim.body.x, sim.body.y, sim.body.z);
}

function fuzz(seed: number) {
  return seeded(seed, () => {
    const random = lcg(seed ^ 0x9e3779b9);
    const sim = new LiquidSim();
    const c = clock(sim);
    let elapsed = 0, frames = 0, flicks = 0, releases = 0;
    let firstNonfinite = "", firstBound = "";
    const recent: string[] = [];
    const record = (action: string) => {
      recent.push("frame " + (frames + 1) + ": " + action);
      if (recent.length > 8) recent.shift();
    };
    let maxBody = 0, maxDropAxis = 0, maxDropRadius = 0;
    let maxDrops = 0, maxRipples = 0, maxMode = 0;
    const coverage = Array<number>(10).fill(0);
    sim.onEvent = (event) => {
      if (event.type === "flick") flicks++;
      if (event.type === "release") releases++;
    };
    while (elapsed < 60 - 1e-9) {
      const dt = Math.min(60 - elapsed, 1 / 240 + random() * (1 / 15 - 1 / 240));
      const action = Math.floor(random() * 10);
      const x = sim.body.x + (random() * 2 - 1) * 12;
      const y = sim.body.y + (random() * 2 - 1) * 12;
      let releaseAfterStep = false;
      if (random() < 0.3) {
        coverage[action]!++;
        switch (action) {
          case 0: record("hover(" + x + ", " + y + ")"); sim.hover(x, y); break;
          case 1: {
            const hx = sim.body.x + (random() * 2 - 1);
            const hy = sim.body.y + (random() * 2 - 1);
            record("hover(" + hx + ", " + hy + ")");
            sim.hover(hx, hy);
            break;
          }
          case 2: record("leave()"); sim.leave(); break;
          case 3: record("pressStart(" + x + ", " + y + ")"); sim.pressStart(x, y); break;
          case 4: record("pressMove(" + x + ", " + y + ")"); sim.pressMove(x, y); break;
          case 5: record("pressEnd()"); sim.pressEnd(); break;
          case 6: {
            const angle = random() * Math.PI * 2;
            const { x: bx, y: by } = sim.body;
            record("flick from (" + bx + ", " + by + "), angle " + angle + ", dt " + dt);
            sim.pressStart(bx, by);
            sim.pressMove(bx + 3 * Math.cos(angle), by + 3 * Math.sin(angle));
            releaseAfterStep = true;
            break;
          }
          case 7: {
            const state = STATES[Math.floor(random() * STATES.length)]!;
            record("setState(" + state + ")");
            sim.setState(state);
            break;
          }
          case 8: {
            const level = random();
            record("setLevel(" + level + ")");
            sim.setLevel(level, c.now);
            break;
          }
          case 9: record("hover(body.x + 1.5, body.y)"); sim.hover(sim.body.x + 1.5, sim.body.y); break;
        }
      }
      const previousBody = { ...sim.body };
      c.step(dt);
      // sim.step deliberately caps elapsed simulation time at 50 ms; cover 60 integrated seconds.
      elapsed += Math.min(dt, 1 / 20);
      frames++;
      if (releaseAfterStep) sim.pressEnd();
      const bad = finiteFields(sim);
      if (bad.length && !firstNonfinite) firstNonfinite = "frame " + frames + ": " + bad.join(", ");
      const body = magnitude(sim);
      const mode = Math.max(...Array.from(sim.modeC, Math.abs), ...Array.from(sim.modeS, Math.abs));
      maxBody = Math.max(maxBody, body);
      maxMode = Math.max(maxMode, mode);
      maxDrops = Math.max(maxDrops, sim.drops.length);
      maxRipples = Math.max(maxRipples, sim.ripples.length);
      for (const d of sim.drops) {
        maxDropAxis = Math.max(maxDropAxis, Math.abs(d.x), Math.abs(d.y), Math.abs(d.z));
        maxDropRadius = Math.max(maxDropRadius, Math.hypot(d.x, d.y, d.z));
      }
      if (!firstBound && (body > 2.2 || mode > 0.28 + EPS ||
          sim.drops.length > MAX_DROPS || sim.ripples.length > MAX_RIPPLES ||
          sim.drops.some(d => Math.max(Math.abs(d.x), Math.abs(d.y), Math.abs(d.z)) > sim.extent + EPS))) {
        firstBound = JSON.stringify({ frames, elapsed, recent: [...recent], dt, state: sim.state,
          dragging: sim.dragging, previousBody, body: sim.body, distance: body, mode,
          drops: sim.drops.length, ripples: sim.ripples.length });
      }
    }
    return { seed, frames, elapsed, wallSeconds: c.now / 1000, coverage, flicks, releases,
      maxBody, maxDropAxis, maxDropRadius, maxDrops, maxRipples, maxMode, firstNonfinite, firstBound };
  });
}

function observeRelease(sim: LiquidSim, c: ReturnType<typeof clock>, seconds: number, direction = { x: 1, y: 0 }) {
  const samples: { time: number; distance: number; speed: number; drops: number; projection: number }[] = [];
  const initiallyEmpty = sim.drops.every(d => d.orbit >= 0);
  let previous = { ...sim.body };
  for (let i = 1; i <= Math.round(seconds / DT); i++) {
    c.step();
    const { x, y, z } = sim.body;
    samples.push({ time: i * DT, distance: magnitude(sim),
      speed: Math.hypot(x - previous.x, y - previous.y, z - previous.z) / DT,
      drops: sim.drops.filter(d => d.orbit < 0).length,
      projection: x * direction.x + y * direction.y });
    previous = { ...sim.body };
  }
  // A crossing through the tolerance is not settling: all later samples must also qualify.
  const lastUnsettled = samples.findLastIndex(s => s.distance > 0.02 || s.speed > 0.05);
  const lastDrop = samples.findLastIndex(s => s.drops > 0);
  return {
    samples,
    settledAt: samples[lastUnsettled + 1]?.time ?? Infinity,
    mergedAt: lastDrop === -1 && initiallyEmpty ? 0 : samples[lastDrop + 1]?.time ?? Infinity,
    overshoot: Math.max(0, -Math.min(...samples.map(s => s.projection))),
    end: samples[samples.length - 1]!,
  };
}

describe("LiquidSim physics", () => {
  it("1. stays finite throughout 60 integrated seconds of fuzzing per seed", () => {
    for (const seed of FUZZ_SEEDS) {
      const result = fuzz(seed);
      console.log("finite fuzz", { seed, frames: result.frames, seconds: result.elapsed,
        coverage: result.coverage, flicks: result.flicks, releases: result.releases,
        firstNonfinite: result.firstNonfinite });
      expect(result.coverage.every(n => n > 0), "all input families exercised").toBe(true);
      expect(result.flicks).toBeGreaterThan(0);
      expect(result.firstNonfinite, "seed " + seed).toBe("");
    }
  });

  it("2. bounds body, droplets, counts and Rayleigh coefficients during fuzzing", () => {
    const results = FUZZ_SEEDS.map(fuzz);
    for (const result of results) console.log("bounds", JSON.stringify(result));
    // extent is the renderer's square half-width, so compare each world coordinate.
    expect(results.map(r => r.firstBound).filter(Boolean)).toEqual([]);
    for (const r of results) {
      expect(r.maxBody).toBeLessThanOrEqual(2.2);
      expect(r.maxDropAxis).toBeLessThanOrEqual(3.6 + EPS);
      expect(r.maxDrops).toBeLessThanOrEqual(MAX_DROPS);
      expect(r.maxRipples).toBeLessThanOrEqual(MAX_RIPPLES);
      expect(r.maxMode).toBeLessThanOrEqual(0.28 + EPS);
    }
  });

  it("3. flicks right, reabsorbs all drops by 3s and settles by 4s", () => seeded(SHORT_SEED, () => {
    const sim = new LiquidSim(), c = clock(sim);
    const events: SimEvent[] = [];
    sim.onEvent = e => events.push(e);
    sim.pressStart(0, 0);
    sim.pressMove(3, 0);
    c.step();
    sim.pressEnd();
    const flick = events.find(e => e.type === "flick");
    const count = sim.drops.length;
    const r = observeRelease(sim, c, 4);
    console.log("flick", { flick, count, mergedAt: r.mergedAt, settledAt: r.settledAt, overshoot: r.overshoot, end: r.end });
    expect(flick).toBeDefined();
    expect(r.mergedAt).toBeLessThanOrEqual(3);
    expect(sim.drops).toHaveLength(0);
    expect(r.settledAt).toBeLessThanOrEqual(4);
  }));

  it("3b. recognizes a fast flick whose move and release arrive before the next step", () => seeded(SHORT_SEED, () => {
    const sim = new LiquidSim(), c = clock(sim);
    const events: SimEvent[] = [];
    sim.onEvent = e => events.push(e);
    sim.pressStart(0, 0);
    c.step();
    sim.pressMove(3, 0);
    sim.pressEnd();
    c.step();
    console.log("between-frame flick", { events, drops: sim.drops.length });
    expect(events.some(e => e.type === "flick")).toBe(true);
  }));

  it("4. drags, holds and releases without a flick, overshoots home and settles by 3s", () => seeded(SHORT_SEED, () => {
    const sim = new LiquidSim(), c = clock(sim);
    const events: SimEvent[] = [];
    sim.onEvent = e => events.push(e);
    sim.pressStart(0, 0);
    const splashCount = sim.drops.length;
    const splashDrops = new Set(sim.drops);
    let unexpectedDrop = false;
    let peakDrops = splashCount;
    for (let i = 1; i <= 30; i++) {
      sim.pressMove(1.5 * i / 30, i / 30);
      c.step();
      peakDrops = Math.max(peakDrops, sim.drops.length);
      unexpectedDrop ||= sim.drops.some(d => !splashDrops.has(d));
    }
    for (let i = 0; i < 30; i++) {
      c.step();
      peakDrops = Math.max(peakDrops, sim.drops.length);
      unexpectedDrop ||= sim.drops.some(d => !splashDrops.has(d));
    }
    const held = { ...sim.body };
    sim.pressEnd();
    unexpectedDrop ||= sim.drops.some(d => !splashDrops.has(d));
    const norm = Math.hypot(1.5, 1);
    const r = observeRelease(sim, c, 3, { x: 1.5 / norm, y: 1 / norm });
    peakDrops = Math.max(peakDrops, ...r.samples.map(s => s.drops));
    console.log("drag", { held, splashCount, peakDrops, overshoot: r.overshoot, settledAt: r.settledAt, mergedAt: r.mergedAt, end: r.end });
    expect(sim.dragging).toBe(false);
    expect(held.x).toBeGreaterThan(0.5);
    expect(events.some(e => e.type === "flick" || e.type === "drip")).toBe(false);
    expect(events.filter(e => e.type === "splash")).toHaveLength(1);
    expect(peakDrops).toBeLessThanOrEqual(splashCount);
    expect(unexpectedDrop).toBe(false);
    expect(r.overshoot).toBeGreaterThan(0.01);
    expect(r.settledAt).toBeLessThanOrEqual(3);
  }));

  it("5. follows the same timed pointer script at 30/60/120/144fps", () => {
    const rates = [30, 60, 120, 144];
    const trajectories = rates.map(fps => seeded(SHORT_SEED, () => {
      const sim = new LiquidSim(), c = clock(sim);
      const samples: { x: number; y: number; z: number }[] = [];
      // Every event occurs on a 1/6s boundary shared by all four rates.
      // All rates therefore receive identical coordinates and event timestamps.
      const stride = fps / 6;
      for (let i = 0; i <= 4 * fps; i++) {
        if (i % stride === 0) {
          samples.push({ ...sim.body });
          const tick = i / stride;
          if (tick === 0) sim.pressStart(0, 0);
          if (tick >= 1 && tick <= 3) sim.pressMove(tick * 0.5, tick / 3);
          if (tick === 6) sim.pressEnd();
          if (tick === 15) sim.hover(1.7, -0.3);
          if (tick === 18) sim.leave();
        }
        if (i < 4 * fps) c.step(1 / fps);
      }
      return samples;
    }));
    let max = 0;
    const pairs: Record<string, number> = {};
    let worstTime = 0;
    for (let i = 0; i < rates.length; i++) {
      for (let j = i + 1; j < rates.length; j++) {
        let pair = 0;
        trajectories[i]!.forEach((a, k) => {
          const b = trajectories[j]![k]!;
          const distance = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
          pair = Math.max(pair, distance);
          if (distance > max) { max = distance; worstTime = k / 6; }
        });
        pairs[rates[i] + "/" + rates[j]] = pair;
      }
    }
    console.log("frame-rate", { max, worstTime, pairs });
    expect(max).toBeLessThanOrEqual(0.05);
  });

  it("6a. keeps all outputs finite in each of the five states for 5s", () => {
    for (const state of STATES) seeded(SHORT_SEED, () => {
      const sim = new LiquidSim(), c = clock(sim);
      sim.setState(state);
      for (let i = 0; i < 300; i++) {
        c.step();
        expect(finiteFields(sim), state + " frame " + i).toEqual([]);
      }
    });
  });

  it("6b. collapses in error within 0.5s and recovers by 2s", () => seeded(SHORT_SEED, () => {
    const sim = new LiquidSim(), c = clock(sim);
    sim.setState("error");
    let minimum = Infinity;
    for (let i = 1; i <= 120; i++) {
      c.step();
      if (i <= 30) minimum = Math.min(minimum, sim.body.y);
    }
    console.log("error posture", { minimum, yAt2s: sim.body.y });
    expect(minimum).toBeLessThan(-0.2);
    expect(sim.body.y).toBeGreaterThan(-0.1);
  }));

  it("6c. maintains exactly three thinking orbits and releases them into idle within 3s", () => seeded(SHORT_SEED, () => {
    const sim = new LiquidSim(), c = clock(sim);
    sim.setState("thinking");
    for (let i = 0; i < 300; i++) {
      c.step();
      expect(sim.drops.filter(d => d.orbit >= 0).map(d => d.orbit).sort()).toEqual([0, 1, 2]);
      expect(sim.drops).toHaveLength(3);
    }
    sim.setState("idle");
    expect(sim.drops.filter(d => d.orbit >= 0)).toHaveLength(0);
    const r = observeRelease(sim, c, 3);
    console.log("thinking release", { mergedAt: r.mergedAt, remaining: sim.drops.length });
    expect(r.mergedAt).toBeLessThanOrEqual(3);
    expect(sim.drops).toHaveLength(0);
  }));

  it("7. is asleep after 60 s of quiet idle and wakes on a nearby hover", () => {
    const results = FUZZ_SEEDS.map(seed => seeded(seed, () => {
      const sim = new LiquidSim(), c = clock(sim);
      let firstSleep = Infinity;
      for (let i = 1; i <= 3600; i++) {
        c.step();
        if (sim.sleeping) firstSleep = Math.min(firstSleep, i * DT);
      }
      const asleep = sim.sleeping;
      sim.hover(sim.body.x + 1.5, sim.body.y);
      c.step();
      return { seed, firstSleep, asleep, afterHover: sim.sleeping };
    }));
    console.log("sleep", results);
    for (const r of results) {
      expect(r.asleep, "seed " + r.seed).toBe(true);
      expect(r.afterHover).toBe(false);
    }
  });
});


describe("coach mascot state tuning", () => {
  it("limits listening and speaking ripple slopes and keeps speaking glow below one third of the prototype", () => seeded(SHORT_SEED, () => {
    for (const state of ["listening", "speaking"] as const) {
      const sim = new LiquidSim(), c = clock(sim);
      sim.setState(state);
      for (let i = 0; i < 300; i++) {
        sim.setLevel(i % 60 < 30 ? 1 : 0, c.now);
        c.step();
        expect(sim.cym * 10).toBeLessThanOrEqual(0.15);
        for (const ripple of sim.ripples) expect(ripple.amp * ripple.k).toBeLessThanOrEqual(0.15);
        expect(sim.glow).toBeLessThan(0.45);
      }
    }
  }));
  it("keeps all three thinking beads at the specified size and brightens currents", () => seeded(SHORT_SEED, () => {
    const sim = new LiquidSim(), c = clock(sim);
    sim.setState("thinking");
    for (let i = 0; i < 180; i++) c.step();
    expect(sim.drops).toHaveLength(3);
    sim.drops.forEach((drop, i) => expect(drop.r).toBeCloseTo(0.17 - 0.025 * i));
    expect(sim.currents).toBeGreaterThan(0.9);
  }));
  it("floors the error squash at 0.5 before recovery", () => seeded(SHORT_SEED, () => {
    const sim = new LiquidSim(), c = clock(sim);
    sim.setState("error");
    for (let i = 0; i < 30; i++) {
      c.step();
      expect(sim.deform[4]).toBeGreaterThanOrEqual(0.5 - EPS);
    }
  }));
  it("ignores a zero or negative step, so a blink can never freeze the eyes shut", () => seeded(SHORT_SEED, () => {
    const sim = new LiquidSim(), c = clock(sim);
    sim.setState("listening");
    let shutFor = 0, longest = 0;
    for (let i = 0; i < 600; i++) {
      if (i % 7 === 0) sim.step(-1 / 60, c.now);
      if (i % 11 === 0) sim.step(0, c.now);
      c.step();
      shutFor = sim.eyeOpen < 0.3 ? shutFor + DT : 0;
      longest = Math.max(longest, shutFor);
    }
    expect(longest).toBeLessThan(0.25);
  }));
  it("plays each reaction and the greeting, then settles back to idle", () => seeded(SHORT_SEED, () => {
    for (const run of [(s: LiquidSim) => s.react("clean"), (s: LiquidSim) => s.react("stumble"), (s: LiquidSim) => s.greet()]) {
      const sim = new LiquidSim(), c = clock(sim);
      for (let i = 0; i < 60; i++) c.step();
      run(sim);
      let peak = 0;
      for (let i = 0; i < 300; i++) {
        c.step();
        peak = Math.max(peak, Math.abs(sim.deform[4]! - 1), sim.reach.r, sim.glow);
      }
      expect(peak).toBeGreaterThan(0.05);
      expect(sim.reach.r).toBeLessThan(0.02);
      expect(Math.hypot(sim.body.x, sim.body.y)).toBeLessThan(0.15);
    }
  }));
  it("purrs with happy eyes when stroked slowly, and gets grumpy after a burst of pokes", () => seeded(SHORT_SEED, () => {
    const sim = new LiquidSim(), c = clock(sim);
    for (let i = 0; i < 60; i++) c.step();
    for (let i = 0; i < 150; i++) {
      const t = i / 60;
      sim.hover(0.35 * Math.sin(t * 2.2), 0.1 + 0.12 * Math.sin(t * 1.3));
      c.step();
    }
    expect(sim.eyeMood[0]).toBeGreaterThan(0.5);
    sim.leave();
    for (let i = 0; i < 120; i++) c.step();
    for (let i = 0; i < 5; i++) {
      sim.pressStart(0.15, 0.1);
      for (let j = 0; j < 4; j++) c.step();
      sim.pressEnd();
      for (let j = 0; j < 8; j++) c.step();
    }
    for (let i = 0; i < 20; i++) c.step();
    expect(sim.eyeMood[2]).toBeGreaterThan(0.3);
    expect(sim.eyeMood[3]).toBeGreaterThan(0.3);
  }));
  it("recovers from the error collapse even when a long frame lands on the recovery beat", () => seeded(SHORT_SEED, () => {
    // 60 fps up to just before 0.55 s, one 50 ms hitch across the beat, then 60 fps again.
    const sim = new LiquidSim(), c = clock(sim);
    sim.setState("error");
    for (let i = 0; i < 32; i++) c.step(1 / 60);
    c.step(1 / 20);
    for (let i = 0; i < 180; i++) c.step(1 / 60);
    expect(sim.eyeOpen).toBeGreaterThan(0.8);
  }));
  it("draws nothing at rest: settles and sleeps within 3 s, then lives only in short scheduled bursts", () => {
    for (const seed of FUZZ_SEEDS) seeded(seed, () => {
      const sim = new LiquidSim(), c = clock(sim);
      let frames = 0;
      while (!sim.sleeping && frames < 600) { c.step(); frames++; }
      expect(frames / 60).toBeLessThan(3);
      expect(sim.wakeAt).not.toBeNull();
      const gap = sim.wakeAt! - c.now;
      expect(gap).toBeGreaterThanOrEqual(3500);
      expect(gap).toBeLessThanOrEqual(16000);
      // Each burst wakes it, plays, and settles back to sleep quickly with the next one booked.
      const lengths: number[] = [];
      for (let i = 0; i < 12; i++) {
        sim.startBurst(sim.wakeAt!);
        expect(sim.sleeping).toBe(false);
        let burst = 0;
        while (!sim.sleeping && burst < 600) { c.step(); burst++; }
        lengths.push(burst / 60);
        expect(sim.wakeAt).not.toBeNull();
      }
      // A blink or glance settles in about two seconds; an antic, with its droplets to merge back, in under 6.5.
      lengths.sort((x, y) => x - y);
      expect(lengths[Math.floor(lengths.length / 2)]!).toBeLessThan(2.5);
      expect(lengths.at(-1)!).toBeLessThan(6.5);
    });
  });
  it("dozes off once rested past the cutoff and books no more bursts until someone comes near", () => seeded(SHORT_SEED, () => {
    const sim = new LiquidSim(), c = clock(sim);
    while (!sim.sleeping) c.step();
    sim.startBurst(c.now + 61000);
    while (!sim.sleeping) c.step();
    expect(sim.eyeOpen).toBeLessThan(0.2);
    expect(sim.wakeAt).toBeNull();
    sim.hover(1.5, 0);
    expect(sim.sleeping).toBe(false);
  }));
  it("draws no frame from 45 s after the last real input, even with its own antic just before the cutoff", () => {
    for (const seed of FUZZ_SEEDS) seeded(seed, () => {
      const sim = new LiquidSim(), c = clock(sim);
      sim.hover(sim.body.x + 1.5, sim.body.y);
      c.step();
      sim.leave();
      const lastInput = c.now;
      let lateFrames = 0, forced = false, bursts = 0, lastFrame = 0;
      // Drives the sim the way the renderer does: frames while awake, then one timer to the booked burst.
      while (c.now < lastInput + 120000) {
        if (!sim.sleeping) {
          c.step();
          lastFrame = c.now - lastInput;
          if (c.now >= lastInput + 45000) lateFrames++;
          continue;
        }
        if (sim.wakeAt === null) break;
        let at = sim.wakeAt;
        if (!forced && at > lastInput + 20000) {
          forced = true;
          at = Math.max(c.now, lastInput + 28000);
          c.wait(at - c.now);
          const random = Math.random;
          Math.random = () => 0.85;
          try { sim.startBurst(at); } finally { Math.random = random; }
        } else {
          c.wait(at - c.now);
          sim.startBurst(at);
        }
        bursts++;
      }
      console.log("idle cutoff", { seed, lastFrameS: +(lastFrame / 1000).toFixed(2), bursts });
      expect(forced, "seed " + seed).toBe(true);
      expect(lateFrames, "seed " + seed).toBe(0);
      expect(sim.sleeping).toBe(true);
      expect(sim.wakeAt).toBeNull();
      expect(sim.eyeOpen).toBeLessThan(0.2);
      expect(bursts).toBeGreaterThan(1);
    });
  });
  it("lets a still pointer parked nearby count as rest, and wakes when it moves", () => seeded(SHORT_SEED, () => {
    const sim = new LiquidSim(), c = clock(sim);
    sim.hover(sim.body.x + 2, sim.body.y);
    let frames = 0;
    while (!sim.sleeping && frames < 600) { c.step(); frames++; }
    expect(frames / 60).toBeLessThan(4);
    sim.hover(sim.body.x + 1.8, sim.body.y + 0.2);
    expect(sim.sleeping).toBe(false);
  }));
  it("tells listening, thinking and speaking apart at chat size by shape and face, not colour", () => seeded(SHORT_SEED, () => {
    const pose = (state: LiquidState) => {
      const sim = new LiquidSim(), c = clock(sim);
      sim.small = 1;
      sim.setState(state);
      for (let i = 0; i < 90; i++) c.step();
      const [happy, worry, squintL, squintR] = sim.eyeMood;
      return { tall: sim.deform[4]! / sim.deform[0]!, eye: sim.eyeSize, happy, worry, squint: Math.abs(squintL! - squintR!), mouth: sim.mouthOpen };
    };
    const idle = pose("idle"), listening = pose("listening"), thinking = pose("thinking"), speaking = pose("speaking");
    console.log("small poses", { idle, listening, thinking, speaking });
    // Listening: tall, with big round eyes and no mouth.
    expect(listening.tall).toBeGreaterThan(idle.tall + 0.08);
    expect(listening.eye).toBeGreaterThan(idle.eye * 1.15);
    expect(listening.mouth).toBe(0);
    // Thinking: one eye squints (the "hmm"), no mouth.
    expect(thinking.squint).toBeGreaterThan(0.5);
    expect(thinking.mouth).toBe(0);
    // Speaking: a mouth and smiling eyes; the others have neither.
    expect(speaking.mouth).toBeGreaterThan(0.25);
    expect(speaking.happy).toBeGreaterThan(0.4);
    expect(speaking.tall).toBeLessThan(listening.tall - 0.08);
    for (const other of [idle, listening, thinking]) expect(other.happy).toBeLessThan(0.1);
  }));
  it("holds a busy state still from 45 s after the last input, and moves again when the app feeds it", () => seeded(SHORT_SEED, () => {
    for (const state of ["listening", "thinking", "speaking"] as const) {
      const sim = new LiquidSim(), c = clock(sim);
      sim.setState(state);
      const lastInput = c.now;
      let lastFrame = 0;
      while (!sim.sleeping && c.now < lastInput + 60000) { c.step(); lastFrame = c.now - lastInput; }
      expect(sim.sleeping, state).toBe(true);
      expect(sim.wakeAt, state).toBeNull();
      expect(lastFrame, state).toBeLessThan(45000);
      expect(lastFrame, state).toBeGreaterThan(30000);
      c.wait(20000);
      if (state === "thinking") sim.hover(sim.body.x + 1.5, sim.body.y);
      else sim.setLevel(0.6, c.now);
      expect(sim.sleeping, state).toBe(false);
      for (let i = 0; i < 120; i++) c.step();
      expect(sim.sleeping, state).toBe(false);
    }
  }));
  it("keeps animating while busy: listening, thinking and speaking never sleep", () => seeded(SHORT_SEED, () => {
    for (const state of ["listening", "thinking", "speaking"] as const) {
      const sim = new LiquidSim(), c = clock(sim);
      sim.setState(state);
      for (let i = 0; i < 600; i++) c.step();
      expect(sim.sleeping).toBe(false);
    }
  }));
  it("keeps the judge still: no reaching for a nearby pointer", () => seeded(SHORT_SEED, () => {
    const sim = new LiquidSim(), c = clock(sim);
    sim.role = "judge";
    for (let i = 0; i < 120; i++) { sim.hover(1.8, 0.2); c.step(); }
    expect(sim.reach.r).toBeLessThan(0.02);
  }));
  it("chooses the buddy's reaction from the take's evidence", () => {
    expect(reactionForTake({ reached: 1, accuracy: 0.97, restarts: 0, skips: 0 })).toBe("clean");
    expect(reactionForTake({ reached: 1, accuracy: 0.9, restarts: 1, skips: 0 })).toBe("stumble");
    expect(reactionForTake({ reached: 0.6, accuracy: 0.7, restarts: 0, skips: 0 })).toBe("stumble");
    expect(reactionForTake({ reached: 0.9, accuracy: 0.9, restarts: 0, skips: 1 })).toBe("wobble");
  });
  it("uses the complete supplied spinner list and excludes the previous verb", () => {
    expect(spinnerVerbs).toHaveLength(187);
    for (const verb of spinnerVerbs) {
      expect(nextVerb(verb, () => 0)).not.toBe(verb);
      expect(nextVerb(verb, () => 0.9999)).not.toBe(verb);
    }
  });
});
