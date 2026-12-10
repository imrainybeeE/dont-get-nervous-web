import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createFrame, type FramePhase } from "../src/motion/frame.ts";
import { createMotionPreferences } from "../src/motion/preferences.ts";
import { createPresence, FADE } from "../src/motion/presence.ts";
import { MOTION, sampleSpring } from "../src/motion/spring.ts";

function preferenceHarness(initial = false) {
  let reduced = initial;
  const listeners = new Set<() => void>();
  const preferences = createMotionPreferences({
    read: () => reduced,
    subscribe(fn) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
  });
  return {
    preferences,
    set(value: boolean) {
      reduced = value;
      for (const fn of listeners) fn();
    },
  };
}

function harness(slow = 1) {
  let time = 0, next = 0;
  const pending = new Map<number, FrameRequestCallback>();
  const preference = preferenceHarness();
  const frame = createFrame({
    now: () => time, slow, preferences: preference.preferences,
    requestFrame(fn) {
      const id = next++;
      pending.set(id, fn);
      return id;
    },
    cancelFrame(id) { pending.delete(id); },
  });
  function tick(ms = 1000 / 60) {
    time += ms;
    const callbacks = [...pending.values()];
    pending.clear();
    for (const fn of callbacks) fn(time);
  }
  return { frame, pending, preference, tick };
}

describe("frame coordinator", () => {
  it("keeps the presented position and velocity on retarget, then idles exactly at the target", () => {
    const { frame, pending, tick } = harness();
    const s = frame.spring("panel", { ...MOTION.panel });
    expect(frame.spring("panel", { ...MOTION.lens, value: 99 })).toBe(s);
    expect(pending.size).toBe(0);
    s.set(1);
    expect(pending.size).toBe(1);
    tick();
    const { value, velocity } = s;
    expect(value).toBeGreaterThan(0);
    expect(velocity).toBeGreaterThan(0);
    s.set(-1);
    expect(s.value).toBe(value);
    expect(s.velocity).toBe(velocity);
    expect(pending.size).toBe(1);
    for (let i = 0; pending.size && i < 240; i++) tick();
    expect(s.settled).toBe(true);
    expect(s.value).toBe(-1);
    expect(s.velocity).toBe(0);
    expect(pending.size).toBe(0);
    tick(5000);
    expect(pending.size).toBe(0);
    s.set(-1);
    expect(pending.size).toBe(0);
    s.dispose();
    expect(frame.spring("panel", { ...MOTION.panel })).not.toBe(s);
    frame.dispose();
  });

  it("integrates before phases and runs write, read, reconcile, draw once per frame", () => {
    const { frame, pending, tick } = harness();
    const s = frame.spring("panel", MOTION.panel);
    const order: FramePhase[] = [];
    for (const phase of ["draw", "reconcile", "write", "read"] as const) {
      frame.on(phase, () => { order.push(phase); expect(s.value).toBeGreaterThan(0); });
    }
    s.set(1);
    frame.invalidate();
    expect(pending.size).toBe(1);
    tick();
    expect(order).toEqual(["write", "read", "reconcile", "draw"]);
    order.length = 0;
    frame.flush();
    expect(order).toEqual(["write", "read", "reconcile", "draw"]);
    expect(pending.size).toBe(1);
    frame.dispose();
    expect(pending.size).toBe(0);
  });

  it("honors dirty requests during a phase and keeps ticking only while predicates request it", () => {
    const { frame, pending, tick } = harness();
    let writes = 0, active = true;
    const off = frame.on("write", () => {
      if (++writes === 1) frame.invalidate();
    });
    const stop = frame.keepAlive(() => active);
    tick();
    expect(writes).toBe(1);
    expect(pending.size).toBe(1);
    tick();
    expect(writes).toBe(2);
    active = false;
    tick();
    expect(writes).toBe(3);
    expect(pending.size).toBe(0);
    off();
    stop();
    frame.invalidate();
    tick();
    expect(writes).toBe(3);
    expect(pending.size).toBe(0);
    frame.dispose();
  });

  it("samples finite timed strokes with wall or step time, including slow motion", () => {
    const { frame, pending, tick } = harness(2);
    const wall = frame.spring("wall", MOTION.lens);
    const step = frame.spring("step", MOTION.lens);
    wall.set(1, { duration: 100 });
    step.set(1, { duration: 100, clock: "step" });
    tick(100);
    expect(wall.value).toBe(.75);
    expect(wall.velocity).toBe(10);
    expect(step.value).toBeCloseTo((1 / 12) * (2 - 1 / 12));
    tick(100);
    expect(wall.value).toBe(1);
    expect(wall.settled).toBe(true);
    expect(step.settled).toBe(false);
    for (let i = 0; pending.size && i < 20; i++) tick(100);
    expect(step.value).toBe(1);
    expect(step.velocity).toBe(0);
    expect(pending.size).toBe(0);
    frame.dispose();
  });

  it("settles all running springs on live reduced motion and snaps new targets while enabled", () => {
    const { frame, pending, preference, tick } = harness();
    const a = frame.spring("a", MOTION.panel);
    const b = frame.spring("b", MOTION.lens);
    a.set(100);
    b.set(20, { duration: 300 });
    tick();
    expect(a.settled).toBe(false);
    expect(b.settled).toBe(false);
    preference.set(true);
    expect([a.value, a.velocity, a.settled]).toEqual([100, 0, true]);
    expect([b.value, b.velocity, b.settled]).toEqual([20, 0, true]);
    tick();
    expect(pending.size).toBe(0);
    a.set(50);
    expect(a.value).toBe(50);
    tick();
    expect(pending.size).toBe(0);
    preference.set(false);
    a.set(100);
    expect(a.value).toBe(50);
    expect(a.settled).toBe(false);
    frame.dispose();
  });
});

class FakeAnimation {
  playState: AnimationPlayState = "running";
  private resolve: () => void = () => {};
  readonly finished = new Promise<void>(resolve => { this.resolve = resolve; });
  cancelled = false;
  readonly frames: Keyframe[];
  readonly timing: KeyframeAnimationOptions;
  constructor(frames: Keyframe[], timing: KeyframeAnimationOptions) {
    this.frames = frames;
    this.timing = timing;
  }
  cancel() { this.cancelled = true; this.playState = "idle"; }
  finish() { this.playState = "finished"; this.resolve(); }
}

function presenceHarness() {
  const preference = preferenceHarness();
  const animations: FakeAnimation[] = [];
  const style = { opacity: "0.37", transform: "matrix(0.9, 0, 0, 0.9, 0, 0)" };
  const el = {
    hidden: true,
    animate(frames: Keyframe[], timing: KeyframeAnimationOptions) {
      const animation = new FakeAnimation(frames, timing);
      animations.push(animation);
      return animation;
    },
  };
  const presence = createPresence<typeof el>({ preferences: preference.preferences, readStyle: () => style });
  return { preference, animations, style, el, ...presence };
}
const enter = [{ opacity: 0, transform: "scale(.86)" }, { opacity: 1, transform: "none" }];
const exit = [...enter].reverse();
const opts = { enter, exit };

describe("presence", () => {
  it("reopens from actual presented values and ignores even a stale successful exit completion", async () => {
    const { el, present, animations, style, dispose } = presenceHarness();
    present(el, true, opts);
    animations[0]?.finish();
    await Promise.resolve();
    present(el, false, opts);
    expect(el.hidden).toBe(false);
    const closing = animations[1];
    present(el, true, opts);
    expect(closing?.cancelled).toBe(true);
    expect(animations[2]?.frames).toEqual([style, enter[1]]);
    closing?.finish();
    await Promise.resolve();
    expect(el.hidden).toBe(false);
    animations[2]?.finish();
    await Promise.resolve();
    present(el, false, opts);
    animations[3]?.finish();
    await Promise.resolve();
    expect(el.hidden).toBe(true);
    dispose();
  });

  it("finishes an active exit on live reduced motion and uses a 100ms opacity-only fade thereafter", async () => {
    const { el, present, animations, preference, dispose } = presenceHarness();
    present(el, true, opts);
    present(el, false, opts);
    preference.set(true);
    expect(animations[1]?.playState).toBe("finished");
    expect(el.hidden).toBe(true);
    present(el, true, opts);
    expect(animations[2]?.frames).toEqual([{ opacity: 0 }, { opacity: 1 }]);
    expect(animations[2]?.timing).toEqual(FADE);
    await Promise.resolve();
    expect(el.hidden).toBe(false);
    dispose();
  });
});

describe("motion tokens", () => {
  const css = readFileSync(new URL("../src/theme/tokens.css", import.meta.url), "utf8");
  for (const [name, spring] of Object.entries(MOTION)) {
    it(`${name} matches the approved CSS tokens`, () => {
      const pair = new RegExp(`--spring-${name}:\\s*([^;]+);`).exec(css)?.[1];
      expect(pair).toBeDefined();
      expect(pair?.split(/\s+/).map(Number)).toEqual([Number(spring.k.toFixed(1)), Number(spring.c.toFixed(2))]);
      const sampled = sampleSpring(spring);
      if (name === "shake" || name === "recede") {
        expect(sampled.easing).toMatch(/^linear\(0, .+, 1\)$/);
        expect(sampled.duration).toBeGreaterThan(0);
        expect(css).not.toContain(`--ease-spring-${name}:`);
        expect(css).not.toContain(`--duration-spring-${name}:`);
      } else {
        expect(new RegExp(`--ease-spring-${name}:\\s*([^;]+);`).exec(css)?.[1]).toBe(sampled.easing);
        expect(new RegExp(`--duration-spring-${name}:\\s*([^;]+);`).exec(css)?.[1]).toBe(`${sampled.duration}ms`);
      }
    });
  }
});
