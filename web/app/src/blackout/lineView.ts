// Draws one Blackout take: words pop in letter by letter behind a sweeping caret, the line glides on a spring to keep
// the newest word at eye level, misses land red with a jolt, a flash and sparks. Imperative on purpose: every frame
// of this motion runs outside React, on the compositor where it can (WAAPI) and in one rAF loop where it can't.
import type { RehearsalSession } from "../../../src/Rehearsal/index.ts";
import { graphemes } from "../../../src/Support/Text.ts";
import { isRed, LineModel, type HintCue, type LineUpdate, type LineWord, type WordKind } from "./lineModel.ts";
import type { Sparks } from "./sparks.ts";
import { appearanceData } from "../data/appearance.ts";

export interface LineElements {
  root: HTMLElement;
  stage: HTMLElement;
  line: HTMLElement;
  track: HTMLElement;
  caret: HTMLElement;
  ghost: HTMLElement;
  flash: HTMLElement;
  announce: HTMLElement;
}

interface Drawn {
  word: LineWord;
  el: HTMLSpanElement;
  letters: HTMLSpanElement[];
  left: number;
  width: number;
  top: number;
  height: number;
}

/** How long a possible miss stays grey before it turns red, if no later word settles it first. The tracker's live
 *  guess can call a word wrong until the next update (merged number words such as "forty two", the first words of a
 *  restart). */
const HOLD_MS = 700;

/** Calm motion: the system setting or the app's own (appearance.calmMotion sets data-motion on <html>). */
export const calm = (): boolean =>
  matchMedia("(prefers-reduced-motion: reduce)").matches || document.documentElement.dataset.motion === "calm";
/** The student's Effects settings, read at the moment of the effect so a change applies mid-take. */
const effects = () => { const { screenShake, particles } = appearanceData().getSnapshot(); return { shake: screenShake, particles }; };

/** A damped spring sampled as a CSS linear() easing, so one-shot pops run on the compositor. */
function springEasing(stiffness: number, damping: number): { easing: string; duration: number } {
  let x = 0, v = 0, t = 0;
  const samples: number[] = [];
  const step = 1 / 600;
  while (t < 2) {
    for (let s = 0; s < 10; s++) { v += (-stiffness * (x - 1) - damping * v) * step; x += v * step; t += step; }
    samples.push(x);
    if (Math.abs(x - 1) < 0.002 && Math.abs(v) < 0.02) break;
  }
  samples[samples.length - 1] = 1;
  return { easing: `linear(0, ${samples.map((s) => s.toFixed(4)).join(", ")})`, duration: Math.round(t * 1000) };
}
const POP = springEasing(700, 22);
const SLAM = springEasing(900, 17);
const easeOut = (u: number) => 1 - (1 - u) * (1 - u);
const sweepTimeAt = (p: number) => 1 - Math.sqrt(Math.max(0, 1 - p));

export class LineView {
  readonly #el: LineElements;
  readonly #sparks: Sparks | undefined;
  #session: RehearsalSession | undefined;
  #model = new LineModel();
  readonly #drawn = new Map<LineWord, Drawn>();
  #take = 0;
  #zh = false;
  /** The right edge of the hint ghost on the track while it shows, so the line keeps it on screen. */
  #ghostEnd: number | undefined;

  // The line glides on a spring; the caret sweeps to the newest word and reveals letters as it passes them.
  readonly #glide = { x: 0, v: 0, target: 0 };
  readonly #sweep = { from: 0, to: 0, start: 0, duration: 1, x: 0 };
  #frameId = 0;
  #lastFrame = 0;
  #flips: Drawn[] = [];
  #flipFrame = 0;
  #dimTimer = 0;
  readonly #timers = new Set<number>();

  constructor(elements: LineElements, sparks: Sparks | undefined) {
    this.#el = elements;
    this.#sparks = sparks;
  }

  // Takes

  /** Clears the line for a new session's take. */
  begin(session: RehearsalSession): void {
    this.end();
    this.#take++;
    this.#session = session;
    this.#model = new LineModel();
    this.#zh = session.script.language === "zh";
    this.#el.track.classList.toggle("zh", this.#zh);
    this.reset();
  }

  /** Stops reacting to the current take; what is drawn stays until the next `begin` or `reset`. */
  end(): void {
    this.#session = undefined;
    this.#take++;
    for (const timer of this.#timers) clearTimeout(timer);
    this.#timers.clear();
    clearTimeout(this.#dimTimer);
    cancelAnimationFrame(this.#flipFrame);
    this.#flipFrame = 0;
    this.#flips = [];
  }

  reset(): void {
    const { track, ghost, caret } = this.#el;
    for (const el of [...track.querySelectorAll(".bo-w, .bo-ripple")]) el.remove();
    this.#drawn.clear();
    delete ghost.dataset.key;
    ghost.style.opacity = "0";
    this.#ghostEnd = undefined;
    const anchor = this.#anchorX();
    Object.assign(this.#glide, { x: anchor, v: 0, target: anchor });
    Object.assign(this.#sweep, { from: 0, to: 0, start: 0, duration: 1, x: 0 });
    caret.classList.remove("quiet");
    this.#sparks?.clear();
    this.#paint();
  }

  dispose(): void {
    this.end();
    this.#sparks?.clear();
    cancelAnimationFrame(this.#frameId);
    this.#frameId = 0;
  }

  /** Stop moving effects immediately if the student turns on calm motion during a take. */
  motionChanged(): void {
    if (!calm()) return;
    this.#sparks?.clear();
    const { stage, track, ghost } = this.#el;
    for (const el of [stage, ghost, ...track.querySelectorAll(".bo-w, .bo-l, .bo-heard, .bo-ul, .bo-ripple")]) {
      for (const animation of el.getAnimations()) animation.cancel();
    }
    cancelAnimationFrame(this.#frameId);
    this.#frameId = 0;
    this.#glide.x = this.#glide.target;
    this.#glide.v = 0;
    this.#sweep.x = this.#sweep.to;
    this.#paint();
    this.#dimByDistance(this.#sweep.to);
  }

  // Session to line

  sync(): void {
    const session = this.#session;
    if (!session) return;
    this.#el.caret.classList.toggle("quiet", session.audioLevel === 0 || session.phase === "paused");
    const change = this.#model.update(session);
    this.#apply(change);
  }

  #apply(change: LineUpdate): void {
    const take = this.#take;
    for (const word of change.retracted) {
      this.#drawn.get(word)?.el.remove();
      this.#drawn.delete(word);
    }
    const fresh = change.fresh.map((word) => this.#make(word));
    for (const word of change.restyled) { const drawn = this.#drawn.get(word); if (drawn) this.#style(drawn); }
    for (const word of change.held) {
      const heldAt = word.heldAt;
      this.#later(() => {
        if (this.#take !== take || !this.#model.expireHold(word, heldAt)) return;
        const drawn = this.#drawn.get(word);
        if (drawn) { this.#style(drawn); this.#queueFlip(drawn); }
      }, HOLD_MS);
    }
    for (const word of change.flipped) {
      const drawn = this.#drawn.get(word);
      if (drawn) { this.#style(drawn); this.#queueFlip(drawn); }
    }
    for (const word of change.healed) { const drawn = this.#drawn.get(word); if (drawn) this.#settle(drawn); }
    if (!change.hint) this.#updateGhost(undefined);
    this.#layout(fresh, change.liveCursor);
    if (change.hint) this.#updateGhost(change.hint);
  }

  #make(word: LineWord): Drawn {
    const el = document.createElement("span");
    el.className = "bo-w";
    const letters = graphemes(this.#displayText(word.index)).map((char) => {
      const letter = document.createElement("span");
      letter.className = "bo-l";
      letter.textContent = char;
      return letter;
    });
    el.append(...letters);
    const drawn: Drawn = { word, el, letters, left: 0, width: 0, top: 0, height: 0 };
    this.#drawn.set(word, drawn);
    this.#style(drawn);
    return drawn;
  }

  #style({ word, el }: Drawn): void {
    const kind = word.kind;
    el.classList.toggle("close", kind === "close");
    el.classList.toggle("unsure", kind === "unsure" || kind === "held");
    el.classList.toggle("miss", kind === "miss");
    el.classList.toggle("skip", kind === "skip");
    if (kind === "miss" && word.heard) {
      let tag = el.querySelector<HTMLSpanElement>(".bo-heard");
      if (!tag) { tag = document.createElement("span"); tag.className = "bo-heard"; el.append(tag); }
      tag.textContent = word.heard;
    }
    if (kind === "skip" && !el.querySelector(".bo-ul")) {
      const ul = document.createElement("span");
      ul.className = "bo-ul";
      el.append(ul);
    }
  }

  /** The word as written: opening quotes before it and the punctuation after it. */
  #displayText(index: number): string {
    const document = this.#session?.document;
    const range = document?.tokens[index]?.utf16Range;
    if (!document || !range) return "";
    const text = document.body;
    let start = range.lowerBound, end = range.upperBound;
    while (start > 0 && /[“‘"'(\[「『]/u.test(text[start - 1]!)) start--;
    while (end < text.length && /[^\s\p{L}\p{N}]/u.test(text[end]!)) end++;
    return text.slice(start, end);
  }

  #queueFlip(drawn: Drawn): void {
    if (!this.#flips.length) {
      this.#flipFrame = requestAnimationFrame(() => {
        const batch = this.#flips;
        this.#flips = [];
        this.#flipFrame = 0;
        this.#impact(batch.filter((d) => this.#drawn.get(d.word) === d && isRed(d.word.kind)));
      });
    }
    this.#flips.push(drawn);
  }

  /** The take is ending: words still waiting to see if they were wrong go red now, so the last miss still lands. */
  flushHolds(): void {
    const flipped: Drawn[] = [];
    for (const word of this.#model.expireAllHolds()) {
      const drawn = this.#drawn.get(word);
      if (drawn) { this.#style(drawn); flipped.push(drawn); }
    }
    this.#impact(flipped);
  }

  #settle(drawn: Drawn): void {
    if (calm()) return;
    drawn.el.animate([{ transform: "scale(1.06)" }, { transform: "none" }], { duration: POP.duration, easing: POP.easing });
  }

  // Motion

  #kick(): void {
    if (calm()) {
      this.#glide.x = this.#glide.target;
      this.#glide.v = 0;
      this.#sweep.x = this.#sweep.to;
      this.#paint();
      return;
    }
    if (!this.#frameId) { this.#lastFrame = performance.now(); this.#frameId = requestAnimationFrame(this.#frame); }
  }

  readonly #frame = (now: number): void => {
    const glide = this.#glide, sweep = this.#sweep;
    let dt = Math.min(0.05, (now - this.#lastFrame) / 1000);
    this.#lastFrame = now;
    const [k, c] = calm() ? [1600, 80] : [520, 40];
    while (dt > 0) {
      const h = Math.min(dt, 1 / 240);
      glide.v += (-k * (glide.x - glide.target) - c * glide.v) * h;
      glide.x += glide.v * h;
      dt -= h;
    }
    const u = Math.min(1, (now - sweep.start) / sweep.duration);
    sweep.x = sweep.from + (sweep.to - sweep.from) * easeOut(Math.max(0, u));
    const settled = Math.abs(glide.x - glide.target) < 0.05 && Math.abs(glide.v) < 0.05 && u >= 1;
    if (settled) glide.x = glide.target;
    this.#paint();
    this.#frameId = settled ? 0 : requestAnimationFrame(this.#frame);
  };

  #paint(): void {
    this.#el.track.style.transform = `translate3d(${this.#glide.x.toFixed(2)}px,0,0)`;
    this.#el.caret.style.transform = `translate3d(${this.#sweep.x.toFixed(2)}px,0,0)`;
  }

  #anchorX(): number { return Math.round(innerWidth * (innerWidth < 700 ? 0.7 : 0.6)); }
  #fontPx(): number { return parseFloat(getComputedStyle(this.#el.track).fontSize); }
  #gapPx(): number { return this.#fontPx() * (this.#zh ? 0.04 : 0.3); }
  #lineY(): number { const r = this.#el.line.getBoundingClientRect(); return r.top + r.height / 2; }
  #color(name: string): string { return getComputedStyle(this.#el.root).getPropertyValue(name).trim(); }

  #later(run: () => void, ms: number): void {
    const timer = window.setTimeout(() => { this.#timers.delete(timer); run(); }, ms);
    this.#timers.add(timer);
  }

  #ordered(): Drawn[] {
    const result: Drawn[] = [];
    for (const word of this.#model.words) { const drawn = this.#drawn.get(word); if (drawn) result.push(drawn); }
    return result;
  }

  #layout(fresh: Drawn[], liveCursor: number): void {
    const { track, caret } = this.#el;
    const words = this.#ordered();
    for (const drawn of fresh) {
      let next = words.indexOf(drawn) + 1;
      while (next < words.length && !words[next]!.el.isConnected) next++;
      track.insertBefore(drawn.el, words[next]?.el ?? caret);
    }
    for (let i = 0; i < words.length; i++) {
      const drawn = words[i]!;
      drawn.el.classList.toggle("ahead", drawn.word.index >= liveCursor);
      if (drawn.word.kind === "skip") drawn.el.querySelector(".bo-ul")?.classList.toggle("joined", words[i + 1]?.word.kind === "skip");
    }
    for (const drawn of words) {
      drawn.left = drawn.el.offsetLeft; drawn.width = drawn.el.offsetWidth;
      drawn.top = drawn.el.offsetTop; drawn.height = drawn.el.offsetHeight;
    }
    // The caret sits after the last word the speaker has reached; after a restart that is behind the newest word.
    let caretWord: Drawn | undefined;
    for (const drawn of words) if (drawn.word.index < liveCursor) caretWord = drawn;
    const end = caretWord ? caretWord.left + caretWord.width + 4 : 0;
    const reduce = calm();
    const now = performance.now();
    const letterCount = fresh.reduce((n, d) => n + d.letters.length, 0);
    const duration = reduce ? 1 : Math.min(300, Math.max(80, letterCount * 17));
    const sweep = this.#sweep;
    if (end !== sweep.to) Object.assign(sweep, { from: sweep.x, to: end, start: now, duration });
    this.#glide.target = this.#glideTarget(caretWord, end);
    this.#kick();

    const from = sweep.from;
    const delayAt = (x: number) => (reduce || end <= from ? 0 : Math.max(0, duration * sweepTimeAt((x - from) / (end - from)) - 12));
    const take = this.#take;
    for (const drawn of fresh) {
      for (const letter of drawn.letters) {
        this.#revealLetter(letter, drawn.word.kind, delayAt(drawn.left + letter.offsetLeft + letter.offsetWidth / 2), reduce);
      }
      const sparks = effects().particles ? this.#sparks : undefined;
      if (sparks && !reduce && (drawn.word.kind === "said" || drawn.word.kind === "close")) {
        this.#later(() => {
          if (calm() || this.#take !== take || this.#drawn.get(drawn.word) !== drawn) return;
          const font = this.#fontPx();
          sparks.burst(this.#glide.target + drawn.left + drawn.width / 2, this.#lineY() + font * 0.12, {
            count: drawn.word.kind === "close" ? 5 : 9, color: this.#color("--bo-caret"), speed: font * 5.5,
            spreadX: drawn.width * 0.6, gravity: font * 13, up: 0.45, size: 2.2, life: 0.4,
          });
        }, delayAt(drawn.left + drawn.width) + 60);
      }
    }
    clearTimeout(this.#dimTimer);
    this.#dimTimer = window.setTimeout(() => this.#dimByDistance(end), reduce ? 0 : duration + 60);
  }

  #glideTarget(drawn: Drawn | undefined, caretX: number): number {
    let target = this.#anchorX() - caretX;
    // A word wider than the space left of the anchor stays whole on screen.
    if (drawn && drawn.left + target < 16) target = Math.min(16 - drawn.left, innerWidth - 24 - caretX);
    if (this.#ghostEnd !== undefined) target = Math.min(target, innerWidth - 16 - this.#ghostEnd);
    return target;
  }

  /** Older words dim with distance and drop out of the line once they have slid off the left edge. */
  #dimByDistance(end: number): void {
    const reach = this.#anchorX();
    for (const drawn of this.#drawn.values()) {
      const d = (end - (drawn.left + drawn.width)) / reach;
      if (d > 1.3) { drawn.el.style.visibility = "hidden"; continue; }
      drawn.el.style.visibility = "";
      const base = Math.max(0.1, 0.74 - 0.62 * d);
      const opacity = d <= 0.02 ? 1 : isRed(drawn.word.kind) ? Math.max(base, 1 - 0.3 * d) : base;
      drawn.el.style.opacity = opacity.toFixed(3);
    }
  }

  #revealLetter(letter: HTMLSpanElement, kind: WordKind, delay: number, reduce: boolean): void {
    if (reduce) {
      letter.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing: "ease-out", fill: "backwards" });
      return;
    }
    const ink = kind === "held" ? this.#color("--bo-unsure") : this.#color("--bo-hot");
    // Opacity is quick so each letter is readable the moment the caret passes it; the spring carries only the pop.
    letter.animate([{ opacity: 0, filter: "blur(0.05em)" }, { opacity: 1, filter: "blur(0)" }], { duration: 90, delay, easing: "ease-out", fill: "backwards" });
    letter.animate([{ transform: "translateY(0.12em) scale(0.8)" }, { transform: "none" }],
      { duration: POP.duration, delay, easing: POP.easing, fill: "backwards" });
    letter.animate([{ color: ink }, { color: ink, offset: 0.4 }, {}], { duration: 420, delay, easing: "ease-out", fill: "backwards" });
  }

  // One hit per batch of misses (sketch 7): the words go red in a red highlight, the screen jolts and the edges flash.
  #impact(misses: Drawn[]): void {
    if (!misses.length) return;
    misses.sort((a, b) => a.word.index - b.word.index);
    const reduce = calm();
    const { flash, stage, track, caret } = this.#el;
    flash.animate([{ opacity: 0 }, { opacity: 1, offset: 0.2 }, { opacity: 0 }], { duration: reduce ? 240 : 320, easing: "ease-out" });
    if (reduce) return;
    for (const { el } of misses) {
      el.animate([{ transform: "scale(1.18)" }, { transform: "none" }], { duration: SLAM.duration, easing: SLAM.easing });
      el.querySelector(".bo-heard")?.animate([{ opacity: 0, transform: "translateY(-0.4em)" }, { opacity: 1, transform: "none" }],
        { duration: 220, delay: 100, easing: "cubic-bezier(.2,.8,.2,1)", fill: "backwards" });
      el.querySelector(".bo-ul")?.animate([{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }], { duration: 240, easing: "cubic-bezier(.2,.8,.2,1)" });
    }
    const a = 10;
    if (effects().shake) stage.animate([
      { transform: "translate3d(0,0,0)" },
      { transform: `translate3d(${-a}px,${a * 0.25}px,0)`, offset: 0.1 },
      { transform: `translate3d(${a * 0.8}px,${-a * 0.2}px,0)`, offset: 0.24 },
      { transform: `translate3d(${-a * 0.5}px,${a * 0.12}px,0)`, offset: 0.4 },
      { transform: `translate3d(${a * 0.28}px,0,0)`, offset: 0.58 },
      { transform: `translate3d(${-a * 0.12}px,0,0)`, offset: 0.78 },
      { transform: "translate3d(0,0,0)" },
    ], { duration: 300, easing: "linear" });
    const first = misses[0]!, last = misses.at(-1)!;
    const pad = 0.16 * this.#fontPx();
    const ripple = document.createElement("span");
    ripple.className = "bo-ripple";
    const width = last.left + last.width - first.left + pad * 2, height = first.height + pad * 0.6;
    Object.assign(ripple.style, { left: `${first.left - pad}px`, top: `${first.top - pad * 0.3}px`, width: `${width}px`, height: `${height}px` });
    track.insertBefore(ripple, caret);
    ripple.animate([
      { opacity: 0.95, transform: "scale(1)" },
      { opacity: 0, transform: `scale(${1 + 68 / width}, ${1 + 68 / height})` },
    ], { duration: 460, easing: "cubic-bezier(.1,.7,.2,1)" }).finished.then(() => ripple.remove(), () => ripple.remove());
    const sparks = effects().particles ? this.#sparks : undefined;
    if (sparks) {
      const font = this.#fontPx();
      for (const drawn of misses) {
        sparks.burst(this.#glide.target + drawn.left + drawn.width / 2, this.#lineY(), {
          count: 12, color: this.#color("--bo-wrong"), speed: font * 8, spreadX: drawn.width * 0.8, gravity: font * 20, up: 0.2, size: 2.6, life: 0.5,
        });
      }
    }
  }

  // Hints

  /** The next word as a ghost after the caret: its first letter and a line for the rest, then the whole word. */
  #updateGhost(cue: HintCue | undefined): void {
    const ghost = this.#el.ghost;
    if (!cue) {
      this.#ghostEnd = undefined;
      if (ghost.dataset.key) {
        delete ghost.dataset.key;
        ghost.getAnimations().forEach((a) => a.cancel());
        ghost.style.opacity = "0";
      }
      return;
    }
    const key = `${cue.index}:${cue.full ? "full" : "initial"}`;
    if (ghost.dataset.key === key) return;
    ghost.dataset.key = key;
    const text = this.#displayText(cue.index);
    ghost.textContent = text;
    const fullWidth = ghost.offsetWidth;
    if (!cue.full) {
      ghost.textContent = graphemes(text)[0] ?? "";
      const rest = document.createElement("span");
      rest.className = "bo-rest";
      rest.style.width = `${Math.max(0, fullWidth - ghost.offsetWidth - this.#fontPx() * 0.04)}px`;
      ghost.append(rest);
    }
    const x = this.#sweep.to + this.#gapPx() - 4;
    ghost.style.left = `${x}px`;
    ghost.style.opacity = "1";
    this.#ghostEnd = x + fullWidth;
    const room = innerWidth - 16 - (this.#glide.target + x + fullWidth);
    if (room < 0) { this.#glide.target += room; this.#kick(); }
    ghost.animate(calm() ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: "translateY(0.08em)" }, { opacity: 1, transform: "none" }],
      { duration: 220, easing: "cubic-bezier(.2,.8,.2,1)" });
    this.#say(cue.full ? `Next word: ${text}` : `Starts with ${graphemes(text)[0] ?? ""}`);
  }

  /** Tap, click or Space: ask the session for a hint; a ghost that is already full blinks to say there is no more. */
  peek(): void {
    const session = this.#session;
    if (!session) return;
    const ghost = this.#el.ghost;
    const before = ghost.dataset.key;
    session.requestHint();
    if (before && ghost.dataset.key === before) ghost.animate([{ opacity: 0.4 }, { opacity: 1 }], { duration: 200, easing: "ease-out" });
  }

  #say(text: string): void { this.#el.announce.textContent = text; }

  // Window

  resize(): void {
    this.#sparks?.resize();
    const session = this.#session;
    if (!session) return;
    let caretWord: Drawn | undefined;
    for (const drawn of this.#ordered()) {
      drawn.left = drawn.el.offsetLeft; drawn.width = drawn.el.offsetWidth;
      if (drawn.word.index < session.liveCursor) caretWord = drawn;
    }
    this.#glide.target = this.#glideTarget(caretWord, this.#sweep.to);
    this.#kick();
  }

  /** Fades the line out for "Start over"; the next `begin` fades it back in. */
  async fadeOut(): Promise<void> {
    await this.#el.track.animate([{ opacity: 1 }, { opacity: 0 }], { duration: calm() ? 80 : 180, easing: "ease-in", fill: "forwards" }).finished.catch(() => undefined);
  }

  fadeIn(): void {
    const track = this.#el.track;
    track.getAnimations().forEach((a) => a.cancel());
    track.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: "ease-out" });
  }
}
