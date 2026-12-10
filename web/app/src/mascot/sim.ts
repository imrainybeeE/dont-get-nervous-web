// The liquid's physics, in world units: the body's rest radius is 1, y points up, the camera looks down -z.
// No DOM here; liquid.ts feeds pointer input and state and reads the fields below to fill the shader's uniforms.

export type LiquidReaction = "clean" | "stumble";
export type LiquidRole = "coach" | "judge";
export type LiquidState = "idle" | "listening" | "thinking" | "speaking" | "error";
export type SimEvent =
  | { type: "press"; x: number; y: number }
  | { type: "release"; dragged: boolean }
  | { type: "dragstart" }
  | { type: "flick"; vx: number; vy: number; drops: number }
  | { type: "splash"; strength: number; x: number }
  | { type: "drip"; size: number; x: number }
  | { type: "merge"; size: number; x: number }
  | { type: "giggle" }
  | { type: "wake" };

export const MAX_DROPS = 14;
export const MAX_RIPPLES = 10;
/** Ms after the last real activity when it dozes off and stops drawing until someone acts. The doze and its settle
 * must end before 45 s, the app's limit for frames after the last input. A busy state the app stops feeding (no input,
 * no level) settles into its still pose at the same point. */
const DOZE_AFTER = 36000;
/** Past this many ms of rest, only blinks and glances: an antic (up to 6.5 s) could run into the doze. */
const ANTICS_UNTIL = 29000;
const TAU = Math.PI * 2;
const rand = (a: number, b: number) => a + Math.random() * (b - a);
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

class Spring {
  v = 0;
  x: number;
  k: number;
  c: number;
  target: number;
  constructor(x: number, k: number, c: number) {
    this.x = x;
    this.k = k;
    this.c = c;
    this.target = x;
  }
  step(h: number) {
    this.v += (this.k * (this.target - this.x) - this.c * this.v) * h;
    this.x += this.v * h;
  }
  get energy() {
    return Math.abs(this.v) + Math.abs(this.target - this.x) * 2;
  }
}

export interface Drop {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  r: number;
  age: number;
  /** -1 while free; otherwise seconds since it started merging into the body. */
  merging: number;
  /** Thinking satellites are steered on an orbit instead of flying freely. */
  orbit: number;
}
export interface Ripple {
  /** Origin relative to the body centre, so ripples ride the body when it moves. */
  x: number; y: number; z: number;
  age: number;
  amp: number;
  k: number;
  speed: number;
  damp: number;
}

// Rayleigh's shape modes of a free drop: frequency grows with sqrt(m(m-1)(m+2)), viscous damping with (m-1)(2m+1).
// The base is slowed from a real centimetre drop's ~20 Hz to a wobble the eye can follow.
const MODE_W2 = TAU * 2.05;
const MODE_GAMMA2 = 1.7;
const MODES = [2, 3, 4, 5].map((m) => ({
  w: MODE_W2 * Math.sqrt((m * (m - 1) * (m + 2)) / 8),
  g: (MODE_GAMMA2 * (m - 1) * (2 * m + 1)) / 5,
}));

export class LiquidSim {
  // --- Outputs read by the renderer
  readonly body = { x: 0, y: 0, z: 0, r: 1 };
  /** World-from-local deformation of the body (column-major 3x3) and its inverse. */
  readonly deform = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  readonly inverse = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  lipschitz = 1;
  readonly modeC = new Float32Array(4);
  readonly modeS = new Float32Array(4);
  readonly anchor = { x: 0, y: 0, z: 0, r: 0 };
  readonly reach = { x: 0, y: 0, z: 0, r: 0 };
  readonly drops: Drop[] = [];
  readonly ripples: Ripple[] = [];
  readonly dent = { x: 0, y: 0, z: 1, depth: 0 };
  readonly eyeL = { x: 0, y: 0, z: 0 };
  readonly eyeR = { x: 0, y: 0, z: 0 };
  /** Only while speaking: a mouth under the eyes that opens with the voice. */
  readonly mouth = { x: 0, y: 0, z: 0 };
  mouthOpen = 0;
  eyeOpen = 1;
  eyeSize = 1;
  /** Set by the renderer: eyes grow on a small buddy so they read at 28 px. */
  eyeScale = 1;
  /** Eyelid moods for the shader: happy arcs, a worried droop, and each eye's squint (0..1). */
  readonly eyeMood = new Float32Array(4);
  wobble = 0.016;
  cym = 0;
  cymPhase = 0;
  currents = 0.12;
  glow = 0;
  desat = 0;
  caustic = 1;
  sag = 0.05;
  time = Math.random() * 100;
  /** True once nothing moves, so the loop can stop drawing. */
  sleeping = false;
  /** While asleep at rest: the clock time (the `now` step() receives, in ms) for the next moment of idle life, a
   * blink, a glance or a little antic. The renderer wakes the loop then with startBurst(). Null while awake or dozing.
   * All idle life fits in the first DOZE_AFTER ms after the last real activity; then it dozes and draws nothing. */
  wakeAt: number | null = null;
  /** Set by the renderer: 0 from about 56 px up, 1 at about 36 px and below. Small sizes exaggerate each state's shape. */
  small = 0;

  state: LiquidState = "idle";
  extent = 3.6;
  onEvent: ((e: SimEvent) => void) | null = null;

  // --- Internal
  private px = new Spring(0, 140, 7.2);
  private py = new Spring(0, 140, 7.2);
  private sy = new Spring(1, 230, 8.5);
  private scale = new Spring(1, 260, 12);
  private stretchA = 1;
  private stretchTheta = 0;
  private accel = { x: 0, y: 0 };
  private lastV = { x: 0, y: 0 };
  private modes = MODES.map(() => ({ c: 0, s: 0, vc: 0, vs: 0, fc: 0, fs: 0 }));
  private reachX = new Spring(0, 95, 10);
  private reachY = new Spring(0, 95, 10);
  private reachR = new Spring(0, 80, 9);
  private curiosity = 0;
  private lookX = new Spring(0, 160, 18);
  private lookY = new Spring(0, 160, 18);
  private open = new Spring(1, 900, 46);
  private mouthS = new Spring(0, 700, 34);
  private size = new Spring(1, 300, 18);
  private bounce = new Spring(0, 400, 14);
  private happy = new Spring(0, 140, 18);
  private worry = new Spring(0, 140, 18);
  private squintL = new Spring(0, 160, 20);
  private squintR = new Spring(0, 160, 20);
  /** Head tilt in radians, while thinking. */
  private tilt = new Spring(0, 90, 13);
  private dentDepth = new Spring(0, 420, 15);
  private offsetY = new Spring(0, 120, 11);
  private glowS = new Spring(0, 200, 22);
  private currentsS = new Spring(0.12, 6, 5);
  private desatS = new Spring(0, 30, 11);
  private sagS = new Spring(0.05, 60, 9);

  private pointer = { x: 0, y: 0, near: false, lastX: 0, lastY: 0, speed: 0, ripX: 1e9, ripY: 1e9, at: -1e9 };
  private grab: null | { ox: number; oy: number; sx: number; sy: number; dragging: boolean; vx: number; vy: number; lx: number; ly: number; prevX: number; prevY: number; t: number } = null;
  private keyPress = false;
  private level = 0;
  private levelIn = -1;
  private levelAt = -1e9;
  private lastLevel = 0;
  private onsetArmed = true;
  private ringClock = 0;
  private blinkAt = this.time + 2;
  private blinkT = -1;
  private idleKickAt = this.time + 1;
  private action: null | { kind: "stretch" | "shake" | "look" | "hiccup"; t: number } = null;
  private lookHold: null | { x: number; y: number; until: number } = null;
  private tickle: number[] = [];
  private tickleDir = 0;
  private giggle = 0;
  private errorT = -1;
  private calmFor = 0;
  private dozing = false;
  private orbitPhase = 0;
  private reaction: null | { kind: LiquidReaction | "greet"; t: number } = null;
  /** Seconds of slow strokes over the body; past about 0.7 s it leans into the hand and purrs. */
  private petting = 0;
  private lastNearAt = -1e9;
  private burst: null | "blink" | "glance" | "antic" | "doze" = null;
  private burstT = 0;
  private glance = { x: 0, y: 0 };
  /** Clock time of the last frame with real activity (input, a busy state). Its own bursts never move it. */
  private restSince = -1;
  /** Clock time of the last real input, and whether one arrived since the last step. */
  private inputAt = -1;
  private input = true;
  private pokes: number[] = [];
  /** Seconds left of being grumpy after too many pokes in a row. */
  private annoyed = 0;
  private hmmSide = 1;
  private hmmAt = 0;
  /** The judge holds still and attentive: no reaching for the pointer, no idle antics. */
  role: LiquidRole = "coach";
  private lastStepDt = 1 / 60;

  // --- Input

  /** After a take: a happy squish for a clean run, jitters for a stumble. */
  react(kind: LiquidReaction) {
    this.wake();
    this.action = null;
    this.reaction = { kind, t: 0 };
  }

  /** The first-run hello: it rises and waves a little arm of liquid. */
  greet() {
    this.wake();
    this.action = null;
    this.reaction = { kind: "greet", t: 0 };
  }

  setState(state: LiquidState) {
    if (state === this.state) return;
    const was = this.state;
    this.state = state;
    this.wake();
    if (was === "thinking") this.releaseOrbits();
    if (state === "listening") {
      this.sy.v += 2.4;
      this.addRipple(0, 0.1, 1, 0.012, 11, 1.8, 1.6);
    }
    if (state === "thinking") this.spawnOrbits();
    if (state === "speaking") this.addRipple(0, 0, 1, 0.015, 9, 2, 1.5);
    if (state === "error") this.errorT = 0;
    else this.errorT = -1;
    if (state !== "error") this.desatS.target = 0;
  }

  setLevel(level: number, now: number) {
    this.levelIn = clamp(Number(level) || 0, 0, 1);
    this.levelAt = now;
    if (this.state === "listening" || this.state === "speaking") {
      this.input = true;
      if (this.sleeping) this.wake();
    }
  }

  hover(x: number, y: number) {
    const p = this.pointer;
    p.speed = Math.hypot(x - p.lastX, y - p.lastY);
    p.lastX = p.x = x;
    p.lastY = p.y = y;
    p.at = this.time;
    if (!p.near) p.speed = 0;
    p.near = true;
    if (Math.hypot(x - this.body.x, y - this.body.y) < 3.4) this.wake();
  }

  leave() {
    this.pointer.near = false;
  }

  /** Pointer or key down at a world point. */
  pressStart(x: number, y: number, fromKey = false) {
    this.wake();
    const bx = this.body.x, by = this.body.y;
    let dx = x - bx, dy = y - by;
    const len = Math.hypot(dx, dy);
    if (len > 0.92) { dx *= 0.92 / len; dy *= 0.92 / len; }
    const z = Math.sqrt(Math.max(0.02, 1 - dx * dx - dy * dy));
    Object.assign(this.dent, { x: dx, y: dy, z });
    this.dentDepth.target = 0.2;
    this.dentDepth.v += 3;
    this.sy.target = 0.88;
    this.sy.v -= 1.6;
    this.scale.v -= 0.6;
    this.kick(Math.atan2(dy, dx), 0.05 * Math.min(1, len + 0.3));
    this.addRipple(dx, dy, z, 0.045, 9, 2.2, 1.4);
    this.splash(dx, dy, 3, 1);
    this.open.target = 0.25;
    // Poked over and over, it gets grumpy and scoots away from the finger.
    this.pokes = this.pokes.filter((x) => this.time - x < 2.5);
    this.pokes.push(this.time);
    if (this.pokes.length >= 4 && this.annoyed <= 0) {
      this.annoyed = 1.8;
      this.pokes = [];
      this.px.v -= Math.sign(dx || 1) * 2.6;
    }
    if (fromKey) this.keyPress = true;
    else this.grab = { ox: dx, oy: dy, sx: x, sy: y, dragging: false, vx: 0, vy: 0, lx: x, ly: y, prevX: x, prevY: y, t: 0 };
    this.onEvent?.({ type: "press", x: dx, y: dy });
    this.onEvent?.({ type: "splash", strength: 0.7, x: bx + dx });
  }

  pressMove(x: number, y: number) {
    const g = this.grab;
    if (!g) return;
    if (!g.dragging && Math.hypot(x - g.sx, y - g.sy) > 0.14) {
      g.dragging = true;
      this.dentDepth.target = 0.07;
      this.open.target = 0.7;
      this.onEvent?.({ type: "dragstart" });
    }
    g.lx = x;
    g.ly = y;
  }

  pressEnd() {
    const g = this.grab;
    const dragged = !!g?.dragging;
    if (!g && !this.keyPress) return;
    this.grab = null;
    this.keyPress = false;
    this.dentDepth.target = 0;
    this.dentDepth.v -= 2.5;
    this.sy.target = 1;
    this.sy.v += dragged ? 1.5 : 3.4;
    this.open.target = 1;
    this.addRipple(this.dent.x, this.dent.y, this.dent.z, 0.03, 10, 2.4, 1.6);
    if (g && dragged) {
      // A move and release can land between two steps; count that last stretch of motion too.
      if (g.lx !== g.prevX || g.ly !== g.prevY) {
        const a = 1 - Math.exp(-this.lastStepDt * 25);
        g.vx += ((g.lx - g.prevX) / this.lastStepDt - g.vx) * a;
        g.vy += ((g.ly - g.prevY) / this.lastStepDt - g.vy) * a;
      }
      const speed = Math.hypot(g.vx, g.vy);
      if (speed > 4.2) this.flick(g.vx, g.vy, speed);
    }
    this.onEvent?.({ type: "release", dragged });
  }

  /** A press and release without a pointer, for the API. */
  poke() {
    this.pressStart(this.body.x + 0.25, this.body.y + 0.3, true);
    setTimeout(() => this.pressEnd(), 150);
  }

  get dentDepthValue() {
    return this.dentDepth.x;
  }

  get dragging() {
    return !!this.grab?.dragging;
  }

  get stretch() {
    return smooth(0.1, 1.6, Math.hypot(this.body.x, this.body.y));
  }

  // --- Spawning

  private addRipple(x: number, y: number, z: number, amp: number, k: number, speed: number, damp: number) {
    if (this.ripples.length >= MAX_RIPPLES) {
      let weakest = 0;
      let low = Infinity;
      this.ripples.forEach((r, i) => {
        const a = r.amp * Math.exp(-r.damp * r.age);
        if (a < low) { low = a; weakest = i; }
      });
      this.ripples.splice(weakest, 1);
    }
    this.ripples.push({ x, y, z, age: 0, amp, k, speed, damp });
  }

  private addDrop(d: Partial<Drop> & { x: number; y: number; r: number }) {
    if (this.drops.length >= MAX_DROPS) {
      const free = this.drops.findIndex((o) => o.orbit < 0);
      if (free < 0) return;
      this.drops.splice(free, 1);
    }
    this.drops.push({ z: 0, vx: 0, vy: 0, vz: 0, age: 0, merging: -1, orbit: -1, ...d });
  }

  private splash(dx: number, dy: number, n: number, strength: number) {
    const base = Math.atan2(dy, dx);
    const centred = Math.hypot(dx, dy) < 0.2;
    for (let i = 0; i < n; i++) {
      const a = centred ? (i / n) * TAU + rand(-0.4, 0.4) : base + rand(-0.9, 0.9);
      const sp = rand(2.6, 4.4) * strength;
      this.addDrop({
        x: this.body.x + Math.cos(a) * 0.86, y: this.body.y + Math.sin(a) * 0.86, z: rand(0.1, 0.35),
        vx: Math.cos(a) * sp, vy: Math.sin(a) * sp + 0.6, r: rand(0.07, 0.12),
      });
    }
  }

  // A flicked jet breaks the way real ones do (Plateau-Rayleigh): a chain of beads, still joined by a ligament at
  // first, that pulls apart because the lead bead flies fastest, with small satellites between the big ones.
  private flick(vx: number, vy: number, speed: number) {
    const ux = vx / speed, uy = vy / speed;
    const cap = Math.min(speed, 12);
    const n = clamp(Math.round(3 + speed * 0.3), 3, 7);
    const sizes = [0.23, 0.08, 0.17, 0.06, 0.13, 0.05, 0.1];
    let along = 0.62;
    const bend = rand(-1, 1) * 0.6;
    for (let i = 0; i < n; i++) {
      const r = sizes[i]! * rand(0.85, 1.1);
      along += i ? sizes[i - 1]! * 0.9 + r * 0.9 : 0;
      const f = 1 - (i / n) * 0.62;
      this.addDrop({
        x: this.body.x + ux * along, y: this.body.y + uy * along,
        vx: ux * cap * f - uy * bend * i * 0.35, vy: uy * cap * f + ux * bend * i * 0.35,
        r,
      });
    }
    this.px.v -= ux * cap * 0.25;
    this.py.v -= uy * cap * 0.25;
    this.kick(Math.atan2(uy, ux), 0.09);
    this.onEvent?.({ type: "flick", vx, vy, drops: n });
    this.onEvent?.({ type: "splash", strength: Math.min(1, speed / 10), x: this.body.x });
  }

  spawnOrbits() {
    for (let i = 0; i < 3; i++) this.addDrop({ x: this.body.x, y: this.body.y, r: 0.17 - i * 0.025, orbit: i });
  }

  private releaseOrbits() {
    for (const d of this.drops) {
      if (d.orbit < 0) continue;
      d.orbit = -1;
      d.age = 0.3;
    }
  }

  /** An inward push at angle `a` around the silhouette, `amp` world units deep. */
  private kick(a: number, amp: number) {
    const weights = [1, 0.7, 0.45, 0.3];
    this.modes.forEach((m, i) => {
      const n = i + 2;
      const w = MODES[i]!.w * amp * weights[i]!;
      m.vc -= w * Math.cos(n * a);
      m.vs -= w * Math.sin(n * a);
    });
  }

  private wake() {
    this.input = true;
    this.calmFor = 0;
    this.restSince = -1;
    this.wakeAt = null;
    this.burst = null;
    if (this.sleeping || this.dozing) {
      this.sleeping = false;
      if (this.dozing) {
        this.dozing = false;
        this.open.target = 1;
        this.kick(rand(0, TAU), 0.025);
        this.onEvent?.({ type: "wake" });
      }
    }
  }

  /** Wakes a buddy asleep at rest for one short moment of life; it settles and sleeps again on its own. */
  startBurst(now: number) {
    if (!this.sleeping || this.dozing) return;
    this.sleeping = false;
    this.wakeAt = null;
    this.burstT = 0;
    const rested = this.restSince < 0 ? 0 : now - this.restSince;
    const r = Math.random();
    if (rested >= DOZE_AFTER) {
      this.burst = "doze";
      this.dozing = true;
      this.open.target = 0.06;
    } else if (r < 0.5 || (rested > ANTICS_UNTIL && r < 0.75)) {
      this.burst = "blink";
      this.blinkT = 0;
    } else if (r < 0.8 || rested > ANTICS_UNTIL || this.role === "judge" || this.state !== "idle") {
      this.burst = "glance";
      this.glance = Math.random() < 0.5 ? { x: rand(-0.6, 0.6), y: rand(-0.25, 0.35) } : { x: rand(-0.3, 0.3), y: 0.3 };
    } else {
      this.burst = "antic";
      this.idleAction();
    }
  }

  // --- Step

  step(dt: number, now: number) {
    if (!(dt > 0)) return;
    dt = Math.min(dt, 1 / 20);
    this.lastStepDt = Math.max(dt, 1e-4);
    this.time += dt;
    const t = this.time;
    const s = this.state;
    const p = this.pointer;
    const g = this.grab;
    const active = !!g || this.keyPress;

    // A pointer parked nearby without moving counts as rest, so it can't keep the loop drawing.
    const live = p.near && t - p.at < 1.5;
    if (this.input || active || live || this.inputAt < 0) {
      this.inputAt = now;
      this.input = false;
    }
    // A busy state nobody has fed for a while holds its pose, still, instead of animating forever.
    const held = (s === "listening" || s === "thinking" || s === "speaking") && now - this.inputAt > DOZE_AFTER;
    if (held && s === "thinking" && this.drops.some((d) => d.orbit >= 0)) this.releaseOrbits();
    if (!held && s === "thinking" && !this.drops.some((d) => d.orbit >= 0)) this.spawnOrbits();

    // Voice level: the app's when it sent one lately, otherwise a stand-in so the state never looks dead.
    let lvl: number;
    if (now - this.levelAt < 500) lvl = this.levelIn;
    else if (held) lvl = 0;
    else if (s === "listening") lvl = clamp(0.25 + 0.25 * Math.sin(t * 2.3) + 0.3 * Math.max(0, Math.sin(t * 7.1)) * Math.max(0, Math.sin(t * 0.9)), 0, 1);
    else if (s === "speaking") {
      const phrase = smooth(-0.2, 0.25, Math.sin(t * 1.7) + 0.35);
      lvl = phrase * Math.pow(Math.max(0, Math.sin(t * TAU * 3.1 + Math.sin(t * 1.3) * 1.6)), 1.3) * (0.7 + 0.3 * Math.sin(t * 2.9));
    } else lvl = 0;
    const k = lvl > this.level ? 1 - Math.exp(-dt * 35) : 1 - Math.exp(-dt * 9);
    this.level += (lvl - this.level) * k;
    const level = this.level;

    // Pointer proximity: lean, reach, look.
    const bx = this.px.x, by = this.py.x;
    let nearDist = Infinity, dirX = 0, dirY = 0;
    if (p.near && !g) {
      const dx = p.x - bx, dy = p.y - by;
      nearDist = Math.hypot(dx, dy);
      dirX = dx / (nearDist || 1);
      dirY = dy / (nearDist || 1);
    }
    const inside = nearDist < 1.0;
    // Coming back after a while gets a double take: eyes pop, a hop, a blink.
    if (live && nearDist < 3.3) {
      if (now - this.lastNearAt > 2500 && this.state !== "error" && this.role === "coach" && !this.dozing) {
        this.size.v += 5;
        this.bounce.v += 1.8;
        this.blinkAt = Math.min(this.blinkAt, t + 0.3);
      }
      this.lastNearAt = now;
    }
    // Slow strokes over the body are petting; it leans in and purrs.
    const stroking = p.near && nearDist < 1.2 && !g && t - p.at < 0.25 && p.speed < 0.05;
    this.petting = stroking ? Math.min(3, this.petting + dt) : Math.max(0, this.petting - dt);
    const petted = this.petting > 0.7 && this.role === "coach";
    const prox = inside ? 0 : smooth(3.3, 1.2, nearDist);
    const curious = (s === "idle" || s === "listening") && !this.dozing && this.errorT < 0 && this.role === "coach" && !this.reaction;
    this.curiosity += ((prox > 0 && curious ? 1 : 0) - this.curiosity) * (1 - Math.exp(-dt * (prox > 0 ? 4.5 : 4)));
    const want = prox * this.curiosity;
    const tip = Math.min(nearDist - 0.16, 0.55 + 0.75 * want);
    this.reachR.target = want > 0.02 ? 0.34 * Math.min(1, want * 1.4) : 0;
    this.reachX.target = bx + dirX * Math.max(0.4, tip - this.reachR.x * 0.6);
    this.reachY.target = by + dirY * Math.max(0.4, tip - this.reachR.x * 0.6);
    if (want > 0.02 && live) this.calmFor = 0;

    // Hovering on the liquid makes ripples where the pointer moves; quick back-and-forth tickles it.
    if (p.near && inside && !g) {
      const moved = Math.hypot(p.x - p.ripX, p.y - p.ripY);
      if (moved > 0.09) {
        const lx = p.x - bx, ly = p.y - by;
        const z = Math.sqrt(Math.max(0.02, 1 - lx * lx - ly * ly));
        this.addRipple(lx, ly, z, clamp(p.speed * 0.04, 0.005, 0.0115), 13, 1.7, 1.7);
        const vx = p.x - p.ripX;
        p.ripX = p.x;
        p.ripY = p.y;
        const dir = Math.sign(vx);
        if (dir && dir !== this.tickleDir && Math.abs(vx) > 0.05) {
          this.tickleDir = dir;
          this.tickle.push(t);
        }
        this.calmFor = 0;
      }
      this.tickle = this.tickle.filter((x) => t - x < 0.9);
      if (this.tickle.length >= 5 && this.giggle <= 0 && curious) {
        this.giggle = 1.1;
        this.tickle = [];
        this.splash(0, 0.4, 2, 0.6);
        this.onEvent?.({ type: "giggle" });
      }
    } else if (!inside) {
      p.ripX = p.ripY = 1e9;
    }

    // Where the body wants to be.
    let tx = dirX * 0.16 * prox * (curious ? 1 : 0.3);
    let ty = dirY * 0.16 * prox * (curious ? 1 : 0.3);
    if (petted) {
      tx += (p.x - bx) * 0.14;
      ty += (p.y - by) * 0.14;
    }
    if (g) {
      g.t += dt;
      const ix = (g.lx - g.ox), iy = (g.ly - g.oy);
      const d = Math.hypot(ix, iy);
      const L = 1.45;
      const f = d > 1e-4 ? (L * Math.tanh(d / L)) / d : 1;
      tx = ix * f;
      ty = iy * f;
      // Pointer velocity for flicks, smoothed over a few frames.
      const a = 1 - Math.exp(-dt * 25);
      g.vx += ((g.lx - g.prevX) / dt - g.vx) * a;
      g.vy += ((g.ly - g.prevY) / dt - g.vy) * a;
      g.prevX = g.lx;
      g.prevY = g.ly;
    }
    const stiff = g?.dragging ? 520 : 140;
    this.px.k = this.py.k = stiff;
    this.px.c = this.py.c = g?.dragging ? 30 : 7.2;
    this.px.target = tx;
    this.py.target = ty;

    // Per-state posture.
    let syT = active ? (g?.dragging ? 0.97 : 0.88) : 1;
    let scaleT = 1;
    let glowT = 0;
    let currentsT = 0.12;
    let sizeT = 1;
    let lookTX = 0, lookTY = 0;
    let wobble = 0.016;
    let sagT = 0.05;
    this.cym += ((s === "listening" && !held ? 0.002 + 0.013 * level : 0) - this.cym) * (1 - Math.exp(-dt * 12));
    this.cymPhase += dt * TAU * (6.5 + 6 * level);
    const resting = (s === "idle" || held || (s === "error" && this.errorT > 2)) && !active && !live && !this.reaction && !this.action &&
      this.giggle <= 0 && this.petting === 0;
    this.calmFor = resting ? this.calmFor + dt : 0;
    if ((!resting && !this.burst) || this.restSince < 0) this.restSince = now;
    // Just under a second after the last activity the gentle idle life fades and the body settles, so the loop can stop.
    const settling = resting && this.calmFor > 0.8;
    if (s === "idle" && !active && !settling) syT += 0.016 * Math.sin(t * 1.7);
    const sm = this.small;
    let tiltT = 0;
    if (s === "listening") {
      // All ears: tall, with big round eyes looking up a little.
      sagT = 0.015;
      if (!active) syT = 1.05 + 0.05 * level + 0.07 * sm;
      sizeT = 1.12 + 0.08 * level + 0.14 * sm;
      lookTY = 0.2;
      this.ringClock += held ? 0 : dt * (1.2 + 3.5 * level);
      if (this.ringClock > 1) {
        this.ringClock = 0;
        this.addRipple(0, 0.08, 1, 0.003 + 0.0062 * level, 16, 1.3, 2.6);
      }
      if (level - this.lastLevel > 0.06 && this.onsetArmed) {
        this.onsetArmed = false;
        this.kick(Math.PI / 2 + rand(-0.4, 0.4), 0.03 + 0.04 * level);
      }
      if (level < this.lastLevel - 0.02) this.onsetArmed = true;
      wobble = 0.012 + 0.02 * level;
    }
    if (s === "thinking") {
      // Head tilted to one side, eyes up toward it.
      tiltT = this.hmmSide * (0.16 + 0.12 * sm);
      currentsT = 1;
      const drift = held ? 0 : 1;
      lookTX = -this.hmmSide * (0.6 + 0.15 * drift * Math.sin(t * 0.8));
      lookTY = 0.75 + 0.1 * drift * Math.sin(t * 1.3);
      const m3 = this.modes[1]!;
      m3.fc = 0.032 * drift * Math.cos(t * 1.7) * MODES[1]!.w ** 2;
      m3.fs = 0.032 * drift * Math.sin(t * 1.7) * MODES[1]!.w ** 2;
      if (!active) syT += 0.012 * drift * Math.sin(t * 1.2);
    } else {
      this.modes[1]!.fc = this.modes[1]!.fs = 0;
    }
    if (s === "speaking") {
      // Wider, bobbing with the words, eyes smiling.
      if (!active) syT = 0.95 - 0.06 * sm + 0.055 * level;
      scaleT = 1 + 0.035 * level;
      glowT = 0.08 + 0.32 * level;
      if (level > 0.42 && this.onsetArmed) {
        this.onsetArmed = false;
        this.addRipple(rand(-0.15, 0.15), rand(-0.05, 0.2), 1, 0.011, 10, 1.9, 1.6);
        this.bounce.v += 1.6;
      }
      if (level < 0.25) this.onsetArmed = true;
      lookTY = 0.05;
    }
    if (s === "error" && this.errorT >= 0) {
      const e = this.errorT;
      this.errorT += dt;
      // Each beat fires on the frame whose step crosses it, whatever the frame lengths.
      const crossed = (x: number) => e < x && this.errorT >= x;
      if (e === 0) {
        this.sy.v -= 4;
        this.kick(Math.PI / 2, 0.12);
        this.desatS.target = 0.6;
        for (const side of [-1, 1]) {
          this.addDrop({ x: bx + side * 0.8, y: by - 0.5, vx: side * rand(2.4, 3.2), vy: rand(0.3, 1.2), r: rand(0.11, 0.15) });
        }
        this.onEvent?.({ type: "splash", strength: 0.8, x: bx });
      }
      if (crossed(0.55)) {
        this.sy.v += 5.5;
        this.offsetY.v += 1.5;
        this.kick(-Math.PI / 2, 0.06);
        this.open.target = 1;
        this.desatS.target = 0.18;
      }
      if (this.errorT < 0.55) {
        if (!active) syT = 0.6;
        this.offsetY.target = -0.4;
        this.open.target = 0.3;
        lookTY = -0.6;
      } else {
        this.offsetY.target = -0.04;
        if (!active) syT = 0.97 + 0.01 * Math.sin(t * 1.1);
        lookTY = -0.35;
        if (crossed(0.95)) this.px.v += 1.4;
        if (crossed(1.2)) this.px.v -= 1.6;
      }
      wobble = 0.01;
      sagT = this.errorT < 0.55 ? 0.11 : 0.07;
    } else {
      this.offsetY.target = 0;
    }

    // Idle life. While someone is near or a state is busy it wobbles gently; at rest it settles completely and only
    // scheduled moments (startBurst) move it, so an idle buddy draws no frames in between.
    if (settling || this.dozing) {
      wobble = 0;
      if (this.dozing && !active) syT = 1;
    } else if (t > this.idleKickAt) {
      this.idleKickAt = t + rand(1.2, 2.8);
      this.kick(rand(0, TAU), s === "idle" ? 0.022 : 0.012);
    }
    if (this.burst) {
      this.burstT += dt;
      const b = this.burst;
      if (b === "glance") {
        lookTX = this.burstT < 1.1 ? this.glance.x : 0;
        lookTY = this.burstT < 1.1 ? this.glance.y : 0;
      }
      const done = b === "blink" ? this.burstT > 0.3 : b === "glance" ? this.burstT > 1.6 : b === "doze" ? this.burstT > 1.4 : !this.action && this.burstT > 0.3;
      if (done) this.burst = null;
    }
    if (this.action) {
      const a = this.action;
      a.t += dt;
      if (a.kind === "stretch") {
        if (a.t < 0.7) { syT = 1.17; this.open.target = 0.1; }
        else if (a.t - dt < 0.7) { this.sy.v -= 2.5; this.open.target = 1; }
        if (a.t > 1.6) this.action = null;
      } else if (a.kind === "shake") {
        const beats = [0.0, 0.14, 0.28, 0.42];
        beats.forEach((b, i) => {
          if (a.t >= b && a.t - dt < b) {
            this.px.v += (i % 2 ? -1 : 1) * 2.4;
            this.kick(i % 2 ? 0 : Math.PI, 0.05);
          }
        });
        if (a.t >= 0.3 && a.t - dt < 0.3) {
          for (const side of [-1, 1]) this.addDrop({ x: bx + side * 0.9, y: by + 0.25, vx: side * rand(2.2, 3), vy: rand(1.5, 2.5), r: rand(0.06, 0.09) });
          this.onEvent?.({ type: "drip", size: 0.2, x: bx });
        }
        if (a.t > 1) this.action = null;
      } else if (a.kind === "hiccup") {
        for (const beat of [0.05, 0.6]) {
          if (a.t >= beat && a.t - dt < beat) {
            this.bounce.v += 2.4;
            this.sy.v += 2.6;
            this.blinkT = 0;
            this.addDrop({ x: bx + rand(-0.12, 0.12), y: by + 0.9, vx: rand(-0.5, 0.5), vy: rand(2.4, 3), r: rand(0.06, 0.08) });
            this.onEvent?.({ type: "drip", size: 0.15, x: bx });
          }
        }
        if (a.t > 1.3) this.action = null;
      } else {
        lookTX = a.t < 0.8 ? -0.7 : a.t < 1.6 ? 0.7 : 0;
        lookTY = 0.1;
        if (a.t > 2) this.action = null;
      }
    }
    if (this.giggle > 0) {
      this.giggle -= dt;
      this.open.target = 1;
      this.modes[2]!.fc = 0.02 * Math.sin(t * 38) * MODES[2]!.w ** 2;
      this.modes[3]!.fs = 0.014 * Math.sin(t * 45) * MODES[3]!.w ** 2;
      this.bounce.target = 0.06 * Math.abs(Math.sin(t * 16));
      if (this.giggle <= 0) {
        this.open.target = 1;
        this.modes[2]!.fc = this.modes[3]!.fs = 0;
        this.bounce.target = 0;
      }
    }

    // Eyes follow the pointer, or wander.
    if (p.near && !g) {
      const dx = p.x - bx, dy = p.y - by;
      const m = 1 / (1 + Math.hypot(dx, dy) * 0.5);
      lookTX = clamp(dx * m * 0.9, -0.9, 0.9);
      lookTY = clamp(dy * m * 0.9, -0.8, 0.8);
    } else if (g) {
      lookTX = clamp(g.vx * 0.06, -0.8, 0.8);
      lookTY = clamp(g.vy * 0.06, -0.8, 0.8);
    } else if (s === "idle" && !this.action && !this.dozing && !settling) {
      if (!this.lookHold || t > this.lookHold.until) {
        this.lookHold = Math.random() < 0.4 ? { x: 0, y: 0, until: t + rand(1.5, 3) } : { x: rand(-0.6, 0.6), y: rand(-0.3, 0.4), until: t + rand(1.2, 2.6) };
      }
      lookTX = this.lookHold.x;
      lookTY = this.lookHold.y;
    }
    this.lookX.target = lookTX;
    this.lookY.target = lookTY;
    if (!this.dozing && !settling && this.giggle <= 0 && this.blinkT < 0 && t > this.blinkAt && !active && this.errorT < 0) {
      this.blinkT = 0;
      this.blinkAt = t + rand(2.2, 5.5);
    }
    if (this.blinkT >= 0) {
      this.blinkT += dt;
      if (this.blinkT < 0.09) this.open.target = 0.05;
      else {
        this.open.target = this.action?.kind === "stretch" ? 0.1 : 1;
        this.blinkT = -1;
      }
    }

    if (this.reaction) {
      const r = this.reaction;
      const at = (x: number) => r.t >= x && r.t - dt < x;
      r.t += dt;
      this.calmFor = 0;
      if (r.kind === "clean") {
        // Anticipate, pop up with a flash of inner light and a crown of beads, then a pleased squint.
        if (r.t < 0.14) { if (!active) syT = 0.8; this.open.target = 0.6; }
        if (at(0.14)) {
          this.sy.v += 7;
          this.bounce.v += 2.4;
          this.glowS.v += 22;
          this.kick(Math.PI / 2, 0.06);
          for (let i = 0; i < 3; i++) {
            const a = Math.PI / 2 + (i - 1) * 0.55;
            this.addDrop({ x: this.body.x + Math.cos(a) * 0.82, y: this.body.y + Math.sin(a) * 0.82, vx: Math.cos(a) * 2.2, vy: Math.sin(a) * 3.2, r: i === 1 ? 0.14 : 0.1 });
          }
          this.onEvent?.({ type: "drip", size: 0.3, x: this.body.x });
        }
        if (r.t > 0.14 && r.t < 0.8) this.open.target = 1;
        if (at(0.8)) this.open.target = 1;
        if (r.t > 1.3) this.reaction = null;
      } else if (r.kind === "stumble") {
        // A nervous shiver with darting eyes, then a sigh and a reset.
        if (r.t < 1.0) {
          if (Math.floor(r.t * 22) !== Math.floor((r.t - dt) * 22)) {
            this.px.v += rand(-1, 1) * 2.2;
            this.sy.v += rand(-1, 1) * 1.2;
            this.kick(rand(0, TAU), 0.02);
          }
          sizeT = 1.28;
          scaleT = 0.95;
          this.lookX.target = Math.floor(r.t * 5.5) % 2 ? 0.6 : -0.6;
          this.lookY.target = 0.1;
        }
        if (at(1.0)) { this.sy.v -= 2.6; this.blinkT = 0; }
        if (r.t > 1.6) this.reaction = null;
      } else {
        // Greet: stand tall and wave an arm of liquid up to the right.
        if (r.t < 1.5) {
          if (!active) syT = 1.08;
          this.open.target = 1;
          const wave = Math.sin((r.t - 0.25) * 13) * smooth(0.2, 0.45, r.t) * (1 - smooth(1.15, 1.5, r.t));
          this.reachR.target = 0.27 * smooth(0.05, 0.3, r.t) * (1 - smooth(1.2, 1.5, r.t));
          this.reachX.target = this.body.x + 0.98 + 0.22 * wave;
          this.reachY.target = this.body.y + 0.86 - 0.08 * Math.abs(wave);
          this.lookX.target = 0.15;
          this.lookY.target = 0.1;
        }
        if (at(0.05)) this.sy.v += 3;
        if (at(1.5)) this.open.target = 1;
        if (r.t > 1.9) this.reaction = null;
      }
    }

    // Moods: the eyelids carry most of the personality.
    let happyT = 0, worryT = 0, squintLT = 0, squintRT = 0;
    if (s === "error") worryT = this.errorT >= 0 && this.errorT < 0.55 ? 1 : 0.45;
    if (s === "thinking") {
      if (t > this.hmmAt && !held) { this.hmmAt = t + rand(2.5, 4); this.hmmSide *= -1; }
      if (this.hmmSide > 0) squintRT = 0.45 + 0.25 * sm; else squintLT = 0.45 + 0.25 * sm;
    }
    if (s === "speaking") happyT = 0.4 + 0.2 * sm;
    // The mouth flaps with the syllables and stays a little open between them, so a still frame still reads as talking.
    this.mouthS.target = s === "speaking" && !this.reaction ? 0.3 + 0.8 * level : 0;
    const r = this.reaction;
    if (r?.kind === "clean" && r.t > 0.14 && r.t < 1.15) happyT = 1;
    if (r?.kind === "greet" && r.t < 1.6) happyT = 0.9;
    if (r?.kind === "stumble") worryT = 0.9;
    if (this.giggle > 0) happyT = 1;
    if (petted) {
      happyT = Math.max(happyT, 0.85);
      if (!active) syT -= 0.05;
      this.modes[0]!.fc = 0.012 * Math.sin(t * 5) * MODES[0]!.w ** 2;
    } else if (this.giggle <= 0 && !r) this.modes[0]!.fc = 0;
    if (this.annoyed > 0) {
      this.annoyed -= dt;
      squintLT = squintRT = 0.55;
      happyT = worryT = 0;
      this.curiosity = 0;
      if (this.annoyed <= 0) this.blinkT = 0;
    }
    this.happy.target = happyT;
    this.worry.target = worryT;
    this.squintL.target = squintLT;
    this.squintR.target = squintRT;
    this.tilt.target = tiltT;

    this.sy.target = syT;
    this.scale.target = scaleT;
    this.size.target = sizeT;
    this.glowS.target = glowT;
    this.currentsS.target = currentsT;
    this.sagS.target = sagT;
    this.wobble += (wobble - this.wobble) * (1 - Math.exp(-dt * (settling ? 7 : 3)));

    // Integrate at 240 Hz so stiff springs stay stable at any frame rate.
    const sub = Math.max(1, Math.ceil(dt * 240));
    const h = dt / sub;
    const springs = [this.px, this.py, this.sy, this.scale, this.reachX, this.reachY, this.reachR, this.lookX, this.lookY,
      this.open, this.size, this.bounce, this.dentDepth, this.offsetY, this.glowS, this.currentsS, this.desatS, this.sagS,
      this.happy, this.worry, this.squintL, this.squintR, this.tilt, this.mouthS];
    for (let i = 0; i < sub; i++) {
      for (const sp of springs) sp.step(h);
      // Acceleration sloshes the drop: it flattens against the push (mode 2 aligned with the acceleration).
      const ax = this.accel.x, ay = this.accel.y;
      const am = Math.min(Math.hypot(ax, ay), 140);
      const a2 = Math.atan2(ay, ax) * 2;
      this.modes.forEach((m, j) => {
        const { w, g: damp } = MODES[j]!;
        let fc = m.fc, fs = m.fs;
        if (j === 0) { fc -= 0.22 * am * Math.cos(a2); fs -= 0.22 * am * Math.sin(a2); }
        m.vc += (fc - w * w * m.c - damp * m.vc) * h;
        m.vs += (fs - w * w * m.s - damp * m.vs) * h;
        m.c = clamp(m.c + m.vc * h, -0.28, 0.28);
        m.s = clamp(m.s + m.vs * h, -0.28, 0.28);
      });
    }
    // Hard limit on how far the body can travel, whatever impulses pile up.
    const far = Math.hypot(this.px.x, this.py.x);
    if (far > 2) {
      const nx = this.px.x / far, ny = this.py.x / far;
      this.px.x = nx * 2;
      this.py.x = ny * 2;
      const out = this.px.v * nx + this.py.v * ny;
      if (out > 0) { this.px.v -= nx * out; this.py.v -= ny * out; }
    }
    const vx = this.px.v, vy = this.py.v;
    const ax = (vx - this.lastV.x) / dt, ay = (vy - this.lastV.y) / dt;
    const sa = 1 - Math.exp(-dt * 30);
    this.accel.x += (ax - this.accel.x) * sa;
    this.accel.y += (ay - this.accel.y) * sa;
    this.lastV.x = vx;
    this.lastV.y = vy;

    // Body transform: vertical squash (volume kept), stretch along the velocity, overall pulse.
    const speed = Math.hypot(vx, vy);
    const aT = 1 + Math.min(0.42, speed * 0.075);
    this.stretchA += (aT - this.stretchA) * (1 - Math.exp(-dt * 20));
    if (speed > 0.3) this.stretchTheta = Math.atan2(vy, vx);
    const sy = clamp(this.sy.x, 0.5, 1.45);
    const sx = 1 / Math.sqrt(sy);
    const sc = this.scale.x;
    const a = this.stretchA, b = 1 / Math.sqrt(a);
    const c = Math.cos(this.stretchTheta), sn = Math.sin(this.stretchTheta);
    // M = R diag(a, b) R^T * diag(sx, sy) * sc ; z = sx * b * sc
    const m00 = c * c * a + sn * sn * b, m01 = c * sn * (a - b), m11 = sn * sn * a + c * c * b;
    const S00 = m00 * sx * sc, S01 = m01 * sy * sc, S10 = m01 * sx * sc, S11 = m11 * sy * sc;
    const ct = Math.cos(this.tilt.x), st = Math.sin(this.tilt.x);
    const A00 = ct * S00 - st * S10, A01 = ct * S01 - st * S11, A10 = st * S00 + ct * S10, A11 = st * S01 + ct * S11;
    const zz = sx * b * sc;
    const D = this.deform;
    D[0] = A00; D[1] = A10; D[2] = 0; D[3] = A01; D[4] = A11; D[5] = 0; D[6] = 0; D[7] = 0; D[8] = zz;
    const det = A00 * A11 - A01 * A10;
    const I = this.inverse;
    I[0] = A11 / det; I[1] = -A10 / det; I[2] = 0; I[3] = -A01 / det; I[4] = A00 / det; I[5] = 0; I[6] = 0; I[7] = 0; I[8] = 1 / zz;
    this.lipschitz = Math.min(sx, sy, zz) * Math.min(1, b) * sc;

    // Pulled away from home, the body thins and leaves a pinned base behind it, joined by a neck.
    const away = Math.hypot(this.px.x, this.py.x);
    const stretch = smooth(0.12, 1.5, away);
    this.body.x = this.px.x;
    this.body.y = this.py.x + this.offsetY.x * (1 - stretch) - (1 - sy) * 0.45 + this.bounce.x;
    this.body.r = 1 - 0.13 * stretch;
    Object.assign(this.anchor, { x: 0, y: this.offsetY.x - (1 - sy) * 0.45, z: 0, r: 0.68 * smooth(0.12, 0.9, away) });
    Object.assign(this.reach, { x: this.reachX.x, y: this.reachY.x, z: 0.05, r: Math.max(0, this.reachR.x) });

    // Modes out.
    this.modes.forEach((m, j) => {
      this.modeC[j] = m.c;
      this.modeS[j] = m.s;
    });

    // Ripples age and fade.
    for (const r of this.ripples) r.age += dt;
    for (let i = this.ripples.length - 1; i >= 0; i--) {
      const r = this.ripples[i]!;
      if (r.amp * Math.exp(-r.damp * r.age) < 0.0006 || r.age > 4) this.ripples.splice(i, 1);
    }

    // Droplets: thrown, pulled home by surface tension, merged on contact.
    this.orbitPhase += dt;
    const S = this.extent;
    for (let i = this.drops.length - 1; i >= 0; i--) {
      const d = this.drops[i]!;
      d.age += dt;
      if (d.orbit >= 0) {
        const th = this.orbitPhase * (1.25 + d.orbit * 0.22) + (d.orbit * TAU) / 3;
        const rad = 1.32 + 0.3 * Math.sin(this.orbitPhase * 0.8 + d.orbit * 2.1);
        const tilt = 0.95 + d.orbit * 0.35;
        const ox = Math.cos(th) * rad, oy = Math.sin(th) * rad * Math.cos(tilt), oz = Math.sin(th) * rad * Math.sin(tilt);
        const e = 1 - Math.exp(-dt * Math.min(6, 1 + d.age * 4));
        d.x += (this.body.x + ox - d.x) * e;
        d.y += (this.body.y + oy * 0.8 + 0.1 - d.y) * e;
        d.z += (oz * 0.8 - d.z) * e;
        continue;
      }
      if (d.merging >= 0) {
        d.merging += dt;
        d.r *= Math.exp(-dt * 16);
        d.x += (this.body.x - d.x) * (1 - Math.exp(-dt * 6));
        d.y += (this.body.y - d.y) * (1 - Math.exp(-dt * 6));
        if (d.r < 0.012) this.drops.splice(i, 1);
        continue;
      }
      const dx = this.body.x - d.x, dy = this.body.y - d.y;
      const dist = Math.hypot(dx, dy);
      const pull = 11 * smooth(0.12, 0.55, d.age);
      const drag = 1.9;
      d.vx += (dx * pull - d.vx * drag) * dt;
      d.vy += (dy * pull - d.vy * drag - 3 * smooth(0.05, 0.3, d.age)) * dt;
      d.vz += (-d.z * 30 - d.vz * 6) * dt;
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      d.z += d.vz * dt;
      const wall = S - d.r - 0.12;
      if (Math.abs(d.x) > wall) { d.x = Math.sign(d.x) * wall; d.vx *= -0.35; }
      if (Math.abs(d.y) > wall) { d.y = Math.sign(d.y) * wall; d.vy *= -0.35; }
      if (d.age > 0.18 && dist < this.body.r * 0.95 + d.r * 0.2) {
        d.merging = 0;
        const ang = Math.atan2(-dy, -dx);
        const lx = -dx / (dist || 1) * 0.9, ly = -dy / (dist || 1) * 0.9;
        this.addRipple(lx, ly, Math.sqrt(Math.max(0.02, 1 - lx * lx - ly * ly)), 0.012 + d.r * 0.12, 12, 1.8, 1.8);
        this.kick(ang, -d.r * 0.22);
        this.onEvent?.({ type: "merge", size: clamp(d.r / 0.25, 0, 1), x: d.x });
      }
    }
    // Droplets that touch each other coalesce.
    for (let i = 0; i < this.drops.length; i++) {
      for (let j = i + 1; j < this.drops.length; j++) {
        const a1 = this.drops[i]!, b1 = this.drops[j]!;
        if (a1.orbit >= 0 || b1.orbit >= 0 || a1.merging >= 0 || b1.merging >= 0 || a1.age < 0.4 || b1.age < 0.4) continue;
        if (Math.hypot(a1.x - b1.x, a1.y - b1.y, a1.z - b1.z) < (a1.r + b1.r) * 0.75) {
          const m1 = a1.r ** 3, m2 = b1.r ** 3, mt = m1 + m2;
          a1.x = (a1.x * m1 + b1.x * m2) / mt; a1.y = (a1.y * m1 + b1.y * m2) / mt;
          a1.vx = (a1.vx * m1 + b1.vx * m2) / mt; a1.vy = (a1.vy * m1 + b1.vy * m2) / mt;
          a1.r = Math.cbrt(mt);
          this.drops.splice(j, 1);
          j--;
        }
      }
    }

    // Eyes sit just under the front surface and ride the deformation.
    this.eyeOpen = clamp(this.open.x, 0.04, 1.15);
    this.eyeMood[0] = clamp(this.happy.x, 0, 1);
    this.eyeMood[1] = clamp(this.worry.x, 0, 1);
    this.eyeMood[2] = clamp(this.squintL.x, 0, 1);
    this.eyeMood[3] = clamp(this.squintR.x, 0, 1);
    this.eyeSize = this.size.x * this.eyeScale;
    const lx = this.lookX.x, ly = this.lookY.x;
    const spread = 0.3;
    const eye = (side: number, out: { x: number; y: number; z: number }) => {
      const ex = side * spread + lx * (0.13 + 0.06 * this.small);
      const ey = 0.13 + ly * (0.11 + 0.05 * this.small);
      const br = this.body.r;
      const ez = Math.sqrt(Math.max(0.05, br * br - ex * ex - ey * ey)) - 0.2;
      out.x = this.body.x + D[0]! * ex + D[3]! * ey;
      out.y = this.body.y + D[1]! * ex + D[4]! * ey;
      out.z = D[8]! * ez;
    };
    eye(-1, this.eyeL);
    eye(1, this.eyeR);
    eye(0, this.mouth);
    this.mouth.x -= D[3]! * 0.27;
    this.mouth.y -= D[4]! * 0.27;
    this.mouthOpen = clamp(this.mouthS.x, 0, 1.1);

    this.glow = Math.max(0, this.glowS.x);
    this.currents = Math.max(0, this.currentsS.x);
    this.desat = clamp(this.desatS.x, 0, 1);
    this.caustic = 1;
    this.sag = clamp(this.sagS.x, 0, 0.15);

    // Sleep once the body has settled at rest, and book the next moment of idle life.
    if ((settling || this.dozing) && !this.burst && !this.sleeping) {
      const energy = springs.reduce((e, sp) => e + sp.energy, 0) + this.modes.reduce((e, m) => e + Math.abs(m.c) + Math.abs(m.s) + Math.abs(m.vc) * 0.1 + Math.abs(m.vs) * 0.1, 0);
      if (energy < 0.004 && !this.drops.length && !this.ripples.length && this.wobble < 0.0005) {
        this.sleeping = true;
        const rested = now - this.restSince;
        this.wakeAt = this.dozing || this.state !== "idle" ? null : Math.min(now + rand(3500, 8000) * (1 + rested / DOZE_AFTER), this.restSince + DOZE_AFTER);
      }
    }
  }

  private idleAction() {
    const r = Math.random();
    if (r < 0.34) {
      this.addDrop({ x: this.body.x + rand(-0.2, 0.2), y: this.body.y + 0.85, vx: rand(-0.8, 0.8), vy: rand(3.4, 4), r: rand(0.1, 0.13) });
      this.sy.v -= 1.2;
      this.onEvent?.({ type: "drip", size: 0.35, x: this.body.x });
    } else if (r < 0.52) this.action = { kind: "stretch", t: 0 };
    else if (r < 0.7) this.action = { kind: "shake", t: 0 };
    else if (r < 0.86) this.action = { kind: "hiccup", t: 0 };
    else this.action = { kind: "look", t: 0 };
  }

  /** Runs the simulation forward without drawing, to pose a still frame. */
  settle(seconds: number) {
    const now = performance.now();
    for (let tt = 0; tt < seconds; tt += 1 / 60) this.step(1 / 60, now);
  }
}
