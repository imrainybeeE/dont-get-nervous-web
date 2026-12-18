import "@fontsource-variable/lexend";
import "./style.css";
import en from "../../../../samples/pitch-en.txt?raw";
import ms from "../../../../samples/pitch-ms.txt?raw";
import zh from "../../../../samples/pitch-zh.txt?raw";
import { FadeSettings, HintLevel, HintSettings } from "../../../src/Memorise/index.ts";
import { LiveToken, type RehearsalResult } from "../../../src/Rehearsal/index.ts";
import { Script, ScriptDocument, type ScriptLanguage } from "../../../src/ScriptModel/index.ts";
import { graphemes } from "../../../src/Support/Text.ts";
import { startDemoRehearsal, type DemoRehearsal } from "../shared/demoRehearsal.ts";
import { blackoutScene } from "../../src/blackout/demo/scene.ts";
import { Sparks } from "../../src/blackout/sparks.ts";

type Kind = "said" | "close" | "unsure" | "held" | "miss" | "skip";
interface Word {
  index: number;
  el: HTMLSpanElement;
  letters: HTMLSpanElement[];
  kind: Kind;
  /** For a held word: what it becomes if the miss is still there when the hold ends. */
  target: Kind;
  /** The session update that started the hold. */
  heldAt: number;
  heard?: string | undefined;
  left: number;
  width: number;
  top: number;
  height: number;
}
interface Run {
  demo: DemoRehearsal | undefined;
  words: Word[];
  byIndex: Map<number, Word>;
  unsubscribe: () => void;
  ended: boolean;
}

const params = new URLSearchParams(location.search);
const speed = Number(params.get("speed")) > 0 ? Number(params.get("speed")) : 1;
const language: ScriptLanguage = params.get("lang") === "zh" ? "zh" : params.get("lang") === "ms" ? "ms" : "en";
const body = { en, zh, ms }[language];
const autoHints = params.get("hints") !== "off";
const sparksOn = params.get("sparks") !== "off";
const scheme = params.get("scheme");
if (scheme === "light" || scheme === "dark") document.documentElement.dataset.scheme = scheme;
document.documentElement.lang = language === "zh" ? "zh-Hans" : language;

const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const light = byId("light"), dark = byId("dark"), stage = byId("stage"), line = byId("line");
const track = byId("track"), caret = byId("caret"), ghost = byId("ghost"), flash = byId("flash");
const controls = byId("controls"), pauseButton = byId<HTMLButtonElement>("pause"), startButton = byId<HTMLButtonElement>("start");
const pausedLabel = byId("paused"), announcer = byId("announce"), summary = byId("summary");
const sparks = new Sparks(byId<HTMLCanvasElement>("sparks"));
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const calm = () => reducedMotion.matches;
const css = getComputedStyle(document.documentElement);
const color = (name: string) => css.getPropertyValue(name).trim();
const isRed = (kind: Kind) => kind === "miss" || kind === "skip";
if (language === "zh") track.classList.add("zh");

// The tracker's live guess can call a word wrong until the next update settles it (merged number words such as
// "forty two", the first words of a restart). A miss turns red once a later word lands and it is still a miss, or
// after this long if the speaker stops there.
const HOLD_MS = 700 / speed;
let update = 0;
// Blackout hides every word, so the session grades each as said from memory and its hint scheduler can fire.
const blackoutFade = FadeSettings.make({ cleanRoundsToInitial: 0, cleanRoundsToHidden: 0 });

// The sheet the light returns to

const sheetDocument = new ScriptDocument(Script.make({ title: "Science fair pitch", body, language }));
const sheetTokens = new Map<number, HTMLSpanElement>();
function renderSheet(): void {
  const root = byId("script");
  const text = sheetDocument.body;
  const tokens = sheetDocument.tokens;
  let offset = 0, next = 0;
  for (const raw of text.split("\n")) {
    const start = offset, end = offset + raw.length;
    offset = end + 1;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("#")) {
      const h = document.createElement("h2");
      h.textContent = trimmed.replace(/^#+\s*/, "");
      root.append(h);
      continue;
    }
    const p = document.createElement("p");
    let cursor = start;
    while (next < tokens.length && tokens[next]!.utf16Range.lowerBound < end) {
      const range = tokens[next]!.utf16Range;
      if (range.lowerBound >= start) {
        p.append(text.slice(cursor, range.lowerBound));
        const span = document.createElement("span");
        span.className = "tok";
        span.textContent = text.slice(range.lowerBound, range.upperBound);
        sheetTokens.set(next, span);
        p.append(span);
        cursor = range.upperBound;
      }
      next++;
    }
    p.append(text.slice(cursor, end));
    root.append(p);
  }
}
renderSheet();

// Motion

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

// The line glides on a spring; the caret sweeps to the newest word and reveals letters as it passes them.
const glide = { x: 0, v: 0, target: 0 };
const sweep = { from: 0, to: 0, start: 0, duration: 1, x: 0 };
let frameId = 0, lastFrame = 0;
const easeOut = (u: number) => 1 - (1 - u) * (1 - u);
const sweepTimeAt = (p: number) => 1 - Math.sqrt(Math.max(0, 1 - p));

function kick(): void {
  if (!frameId) { lastFrame = performance.now(); frameId = requestAnimationFrame(frame); }
}
function frame(now: number): void {
  let dt = Math.min(0.05, (now - lastFrame) / 1000);
  lastFrame = now;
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
  paint();
  frameId = settled ? 0 : requestAnimationFrame(frame);
}
function paint(): void {
  track.style.transform = `translate3d(${glide.x.toFixed(2)}px,0,0)`;
  caret.style.transform = `translate3d(${sweep.x.toFixed(2)}px,0,0)`;
}
const anchorX = () => Math.round(innerWidth * (innerWidth < 700 ? 0.7 : 0.6));
const fontPx = () => parseFloat(getComputedStyle(track).fontSize);
const gapPx = () => fontPx() * (language === "zh" ? 0.04 : 0.3);
const lineY = () => { const r = line.getBoundingClientRect(); return r.top + r.height / 2; };

// Words

let run: Run | undefined;
let doc: ScriptDocument = sheetDocument;

/** The word as written: opening quotes before it and the punctuation after it. */
function displayText(index: number): string {
  const range = doc.tokens[index]!.utf16Range;
  const text = doc.body;
  let start = range.lowerBound, end = range.upperBound;
  while (start > 0 && /[“‘"'(\[「『]/u.test(text[start - 1]!)) start--;
  while (end < text.length && /[^\s\p{L}\p{N}]/u.test(text[end]!)) end++;
  return text.slice(start, end);
}

function kindOf(status: LiveToken["status"]): Kind | undefined {
  switch (status.kind) {
    case "pending": return undefined;
    case "correct": return "said";
    case "approximate": return "close";
    case "unclear": return "unsure";
    case "substituted": return "miss";
    case "skipped": return "skip";
  }
}

function makeWord(index: number): Word {
  const el = document.createElement("span");
  el.className = "w";
  const letters = graphemes(displayText(index)).map((char) => {
    const letter = document.createElement("span");
    letter.className = "l";
    letter.textContent = char;
    return letter;
  });
  el.append(...letters);
  return { index, el, letters, kind: "said", target: "said", heldAt: 0, left: 0, width: 0, top: 0, height: 0 };
}

function setKind(word: Word, kind: Kind): void {
  word.kind = kind;
  const el = word.el;
  el.classList.toggle("close", kind === "close");
  el.classList.toggle("unsure", kind === "unsure" || kind === "held");
  el.classList.toggle("miss", kind === "miss");
  el.classList.toggle("skip", kind === "skip");
  if (kind === "miss" && word.heard) {
    let tag = el.querySelector<HTMLSpanElement>(".heard");
    if (!tag) { tag = document.createElement("span"); tag.className = "heard"; el.append(tag); }
    tag.textContent = word.heard;
  }
  if (kind === "skip" && !el.querySelector(".ul")) {
    const ul = document.createElement("span");
    ul.className = "ul";
    el.append(ul);
  }
}

// Session to line

function onChange(current: Run): void {
  const demo = current.demo;
  if (!demo || current.ended || run !== current) return;
  const session = demo.session;
  update++;
  caret.classList.toggle("quiet", session.audioLevel === 0 || session.phase === "paused");

  const fresh: Word[] = [], retracted: Word[] = [], healed: Word[] = [];
  for (const token of session.tokens) {
    const kind = kindOf(token.status);
    const word = current.byIndex.get(token.index);
    if (!kind) { if (word) retracted.push(word); continue; }
    const heard = token.status.kind === "substituted" ? token.status.heard : undefined;
    if (!word) {
      const made = makeWord(token.index);
      made.heard = heard;
      if (isRed(kind)) hold(current, made, kind); else setKind(made, kind);
      current.byIndex.set(token.index, made);
      fresh.push(made);
    } else if (isRed(kind)) {
      word.heard = heard;
      if (word.kind === "held") word.target = kind;
      else if (isRed(word.kind)) { if (word.kind !== kind) setKind(word, kind); }
      else hold(current, word, kind);
    } else if (word.kind !== kind) {
      if (isRed(word.kind) || word.kind === "held") healed.push(word);
      setKind(word, kind);
    }
  }
  for (const word of retracted) retract(current, word);
  const newest = fresh.reduce((n, w) => Math.max(n, w.index), -1);
  for (const word of current.words) {
    if (word.kind === "held" && word.heldAt < update && word.index < newest) { setKind(word, word.target); queueFlip(current, word); }
  }
  for (const word of healed) settle(word);
  layout(current, fresh, session.liveCursor);
  updateGhost(current);
}

/** Lands a missed word grey and waits; `flip` turns it red if it is still a miss when the hold ends. */
function hold(current: Run, word: Word, target: Kind): void {
  setKind(word, "held");
  word.target = target;
  word.heldAt = update;
  setTimeout(() => {
    if (run !== current || current.ended || current.byIndex.get(word.index) !== word || word.kind !== "held") return;
    setKind(word, word.target);
    queueFlip(current, word);
  }, HOLD_MS);
}

let flips: Word[] = [];
function queueFlip(current: Run, word: Word): void {
  if (!flips.length) requestAnimationFrame(() => { const batch = flips; flips = []; if (run === current) impact(current, batch); });
  flips.push(word);
}

function retract(current: Run, word: Word): void {
  current.byIndex.delete(word.index);
  current.words.splice(current.words.indexOf(word), 1);
  word.el.remove();
}

function settle(word: Word): void {
  if (calm()) return;
  word.el.animate([{ transform: "scale(1.06)" }, { transform: "none" }], { duration: POP.duration, easing: POP.easing });
}

function layout(current: Run, fresh: Word[], liveCursor: number): void {
  const words = current.words;
  for (const word of fresh) {
    let at = words.length;
    while (at > 0 && words[at - 1]!.index > word.index) at--;
    track.insertBefore(word.el, words[at]?.el ?? caret);
    words.splice(at, 0, word);
  }
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    word.el.classList.toggle("ahead", word.index >= liveCursor);
    if (word.kind === "skip") word.el.querySelector(".ul")?.classList.toggle("joined", words[i + 1]?.kind === "skip");
  }
  for (const word of words) {
    word.left = word.el.offsetLeft; word.width = word.el.offsetWidth;
    word.top = word.el.offsetTop; word.height = word.el.offsetHeight;
  }
  // The caret sits after the last word the speaker has reached; after a restart that is behind the newest word.
  let caretWord: Word | undefined;
  for (const word of words) if (word.index < liveCursor) caretWord = word;
  const end = caretWord ? caretWord.left + caretWord.width + 4 : 0;
  const reduce = calm();
  const now = performance.now();
  const letterCount = fresh.reduce((n, w) => n + w.letters.length, 0);
  const duration = reduce ? 1 : Math.min(300, Math.max(80, letterCount * 17));
  if (end !== sweep.to) Object.assign(sweep, { from: sweep.x, to: end, start: now, duration });
  glide.target = glideTarget(caretWord, end);
  kick();

  const from = sweep.from;
  const delayAt = (x: number) => (reduce || end <= from ? 0 : Math.max(0, duration * sweepTimeAt((x - from) / (end - from)) - 12));
  for (const word of fresh) {
    for (const letter of word.letters) revealLetter(letter, word.kind, delayAt(word.left + letter.offsetLeft + letter.offsetWidth / 2), reduce);
    if (sparksOn && !reduce && (word.kind === "said" || word.kind === "close")) {
      const delay = delayAt(word.left + word.width);
      setTimeout(() => {
        if (run !== current || !current.byIndex.has(word.index)) return;
        const x = glide.target + word.left + word.width / 2;
        sparks.burst(x, lineY() + fontPx() * 0.12, {
          count: word.kind === "close" ? 5 : 9, color: color("--caret"), speed: fontPx() * 5.5,
          spreadX: word.width * 0.6, gravity: fontPx() * 13, up: 0.45, size: 2.2, life: 0.4,
        });
      }, delay + 60);
    }
  }
  clearTimeout(dimTimer);
  dimTimer = window.setTimeout(() => dimByDistance(current, end), reduce ? 0 : duration + 60);
}

function glideTarget(word: Word | undefined, caretX: number): number {
  let target = anchorX() - caretX;
  // A word wider than the space left of the anchor stays whole on screen.
  if (word && word.left + target < 16) target = Math.min(16 - word.left, innerWidth - 24 - caretX);
  return target;
}

let dimTimer = 0;
function dimByDistance(current: Run, end: number): void {
  const reach = anchorX();
  for (const word of current.words) {
    const d = (end - (word.left + word.width)) / reach;
    if (d > 1.3) { word.el.style.visibility = "hidden"; continue; }
    word.el.style.visibility = "";
    const base = Math.max(0.1, 0.74 - 0.62 * d);
    const opacity = d <= 0.02 ? 1 : isRed(word.kind) ? Math.max(base, 1 - 0.3 * d) : base;
    word.el.style.opacity = opacity.toFixed(3);
  }
}

function revealLetter(letter: HTMLSpanElement, kind: Kind, delay: number, reduce: boolean): void {
  if (reduce) {
    letter.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing: "ease-out", fill: "backwards" });
    return;
  }
  const ink = kind === "held" ? color("--unsure") : color("--hot");
  // Opacity is quick so each letter is readable the moment the caret passes it; the spring carries only the pop.
  letter.animate([{ opacity: 0, filter: "blur(0.05em)" }, { opacity: 1, filter: "blur(0)" }], { duration: 90, delay, easing: "ease-out", fill: "backwards" });
  letter.animate([{ transform: "translateY(0.12em) scale(0.8)" }, { transform: "none" }],
    { duration: POP.duration, delay, easing: POP.easing, fill: "backwards" });
  letter.animate([{ color: ink }, { color: ink, offset: 0.4 }, {}], { duration: 420, delay, easing: "ease-out", fill: "backwards" });
}

// One hit per batch of misses (sketch 7): the words go red in a red highlight, the screen jolts and the edges flash.
function impact(current: Run, misses: Word[]): void {
  if (!misses.length) return;
  misses.sort((a, b) => a.index - b.index);
  const reduce = calm();
  flash.animate([{ opacity: 0 }, { opacity: 1, offset: 0.2 }, { opacity: 0 }], { duration: reduce ? 240 : 320, easing: "ease-out" });
  for (const word of misses) {
    if (reduce) continue;
    word.el.animate([{ transform: "scale(1.18)" }, { transform: "none" }], { duration: SLAM.duration, easing: SLAM.easing });
    const tag = word.el.querySelector<HTMLSpanElement>(".heard");
    tag?.animate([{ opacity: 0, transform: "translateY(-0.4em)" }, { opacity: 1, transform: "none" }],
      { duration: 220, delay: 100, easing: "cubic-bezier(.2,.8,.2,1)", fill: "backwards" });
    const ul = word.el.querySelector<HTMLSpanElement>(".ul");
    ul?.animate([{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }], { duration: 240, easing: "cubic-bezier(.2,.8,.2,1)" });
  }
  if (reduce) return;
  const a = 10;
  stage.animate([
    { transform: "translate3d(0,0,0)" },
    { transform: `translate3d(${-a}px,${a * 0.25}px,0)`, offset: 0.1 },
    { transform: `translate3d(${a * 0.8}px,${-a * 0.2}px,0)`, offset: 0.24 },
    { transform: `translate3d(${-a * 0.5}px,${a * 0.12}px,0)`, offset: 0.4 },
    { transform: `translate3d(${a * 0.28}px,0,0)`, offset: 0.58 },
    { transform: `translate3d(${-a * 0.12}px,0,0)`, offset: 0.78 },
    { transform: "translate3d(0,0,0)" },
  ], { duration: 300, easing: "linear" });
  const first = misses[0]!, last = misses.at(-1)!;
  const pad = 0.16 * fontPx();
  const ripple = document.createElement("span");
  ripple.className = "ripple";
  const width = last.left + last.width - first.left + pad * 2, height = first.height + pad * 0.6;
  Object.assign(ripple.style, { left: `${first.left - pad}px`, top: `${first.top - pad * 0.3}px`, width: `${width}px`, height: `${height}px` });
  track.insertBefore(ripple, caret);
  ripple.animate([
    { opacity: 0.95, transform: "scale(1)" },
    { opacity: 0, transform: `scale(${1 + 68 / width}, ${1 + 68 / height})` },
  ], { duration: 460, easing: "cubic-bezier(.1,.7,.2,1)" }).finished.then(() => ripple.remove(), () => ripple.remove());
  if (sparksOn) {
    for (const word of misses) {
      sparks.burst(glide.target + word.left + word.width / 2, lineY(), {
        count: 12, color: color("--wrong"), speed: fontPx() * 8, spreadX: word.width * 0.8, gravity: fontPx() * 20, up: 0.2, size: 2.6, life: 0.5,
      });
    }
  }
  void current;
}

// Hints and peeking

/** The next word as a ghost after the caret: its first letter and a line for the rest, then the whole word. */
function updateGhost(current: Run): void {
  const session = current.demo?.session;
  const live = session?.liveCursor ?? -1;
  const token = session?.tokens[live];
  if (!token || token.status.kind !== "pending" || token.hint === undefined || current.byIndex.has(live)) {
    if (ghost.dataset.key) {
      delete ghost.dataset.key;
      ghost.getAnimations().forEach((a) => a.cancel());
      ghost.style.opacity = "0";
    }
    return;
  }
  const full = LiveToken.display(token) === "shown";
  const key = `${live}:${full ? "full" : "initial"}`;
  if (ghost.dataset.key === key) return;
  ghost.dataset.key = key;
  const text = displayText(live);
  ghost.textContent = text;
  const fullWidth = ghost.offsetWidth;
  if (!full) {
    const first = graphemes(text)[0] ?? "";
    ghost.textContent = first;
    const rest = document.createElement("span");
    rest.className = "rest";
    rest.style.width = `${Math.max(0, fullWidth - ghost.offsetWidth - fontPx() * 0.04)}px`;
    ghost.append(rest);
  }
  const x = sweep.to + gapPx() - 4;
  ghost.style.left = `${x}px`;
  ghost.style.opacity = "1";
  const room = innerWidth - 16 - (glide.target + x + fullWidth);
  if (room < 0) { glide.target += room; kick(); }
  ghost.animate(calm() ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: "translateY(0.08em)" }, { opacity: 1, transform: "none" }],
    { duration: 220, easing: "cubic-bezier(.2,.8,.2,1)" });
  say(full ? `Next word: ${text}` : `Starts with ${graphemes(text)[0] ?? ""}`);
}

function peek(): void {
  const session = run?.demo?.session;
  if (!session || run?.ended) return;
  const before = ghost.dataset.key;
  session.requestHint();
  if (ghost.dataset.key === before && before) ghost.animate([{ opacity: 0.4 }, { opacity: 1 }], { duration: 200, easing: "ease-out" });
}

function say(text: string): void { announcer.textContent = text; }

// Light and dark

type State = "light" | "dimming" | "dark" | "leaving";
let state: State = "light";

function resetLine(): void {
  for (const el of [...track.querySelectorAll(".w, .ripple")]) el.remove();
  delete ghost.dataset.key;
  ghost.style.opacity = "0";
  Object.assign(glide, { x: anchorX(), v: 0, target: anchorX() });
  Object.assign(sweep, { from: 0, to: 0, start: 0, duration: 1, x: 0 });
  caret.classList.remove("quiet");
  dark.classList.remove("is-paused");
  pausedLabel.hidden = true;
  pauseButton.textContent = "Pause";
  sparks.clear();
  paint();
}

async function beginTake(): Promise<void> {
  const current: Run = { demo: undefined, words: [], byIndex: new Map(), unsubscribe: () => {}, ended: false };
  run = current;
  flips = [];
  resetLine();
  const demo = await startDemoRehearsal({
    speed, body, language, transcript: blackoutScene, fade: blackoutFade, hints: HintSettings.make({ enabled: autoHints }),
  });
  if (run !== current || current.ended) { void demo.stop(); return; }
  current.demo = demo;
  doc = demo.document;
  current.unsubscribe = demo.session.subscribe(() => onChange(current));
  onChange(current);
  demo.finished.then((result) => { if (run === current && !current.ended) void toLight(result); }, () => {});
}

function endTake(): Run | undefined {
  const current = run;
  if (!current || current.ended) return undefined;
  current.ended = true;
  current.unsubscribe();
  return current;
}

async function startDemo(): Promise<void> {
  if (state !== "light") return;
  state = "dimming";
  const reduce = calm();
  dark.hidden = false;
  dark.classList.add("idle");
  sparks.resize();
  resetLine();
  dark.focus({ preventScroll: true });
  const dim = reduce ? 160 : 450;
  line.animate([{ opacity: 0 }, { opacity: 0 }], { duration: dim });
  dark.animate([{ opacity: 0 }, { opacity: 1 }], { duration: dim, easing: "cubic-bezier(.45,0,.25,1)" });
  if (!reduce) light.animate([{ transform: "scale(1)" }, { transform: "scale(0.97)" }], { duration: dim, easing: "cubic-bezier(.45,0,.25,1)", fill: "forwards" });
  await new Promise((resolve) => setTimeout(resolve, dim));
  if (state !== "dimming") return;
  state = "dark";
  line.animate([{ opacity: 0 }, { opacity: 1 }], { duration: reduce ? 120 : 200, easing: "ease-out" });
  await beginTake();
}

async function startOver(): Promise<void> {
  if (state !== "dark") return;
  const old = endTake();
  if (!old) return;
  void old.demo?.stop();
  say("Starting over");
  const fade = track.animate([{ opacity: 1 }, { opacity: 0 }], { duration: calm() ? 80 : 180, easing: "ease-in" });
  await fade.finished;
  if (state !== "dark") return;
  track.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: "ease-out" });
  await beginTake();
}

async function toLight(finished?: RehearsalResult): Promise<void> {
  if (state !== "dark" && state !== "dimming") return;
  state = "leaving";
  const current = endTake();
  const session = current?.demo?.session;
  const result = finished ?? (session ? await session.finish().catch(() => undefined) : undefined);
  controls.classList.remove("shown");
  clearTimeout(controlsTimer);
  const reduce = calm();
  if (finished && !reduce) await new Promise((resolve) => setTimeout(resolve, 700));
  line.animate([{ opacity: 1 }, { opacity: 0 }], { duration: reduce ? 120 : 220, easing: "ease-in", fill: "forwards" });
  const rise = dark.animate([{ opacity: 1 }, { opacity: 0 }], { duration: reduce ? 200 : 650, delay: reduce ? 0 : 120, easing: "cubic-bezier(.3,0,.2,1)", fill: "forwards" });
  if (!reduce) light.animate([{ transform: "scale(0.97)" }, { transform: "scale(1)" }], { duration: 650, delay: 120, easing: "cubic-bezier(.2,.7,.2,1)", fill: "forwards" });
  if (session && result) markSheet(session.tokens, result, reduce ? 0 : 520);
  await rise.finished;
  rise.cancel();
  line.getAnimations().forEach((a) => a.cancel());
  dark.hidden = true;
  if (run === current) run = undefined;
  state = "light";
  startButton.focus();
}

/** Back on the sheet, the words that went wrong stay marked where they are in the script. */
function markSheet(tokens: readonly LiveToken[], result: RehearsalResult, delay: number): void {
  for (const span of sheetTokens.values()) span.classList.remove("miss", "skip");
  let n = 0;
  for (const token of tokens) {
    const kind = token.status.kind;
    if (kind !== "substituted" && kind !== "skipped") continue;
    const span = sheetTokens.get(token.index);
    if (!span) continue;
    if (kind === "substituted") span.title = `You said "${token.status.heard}"`;
    setTimeout(() => span.classList.add(kind === "substituted" ? "miss" : "skip"), delay + 30 * n++);
  }
  const report = result.report;
  const fromMemory = tokens.filter((t) => (t.status.kind === "correct" || t.status.kind === "approximate") && t.hint !== HintLevel.full).length;
  const parts = [`${fromMemory} of ${tokens.length} words from memory`];
  if (report.restarts) parts.push(`${report.restarts} ${report.restarts === 1 ? "restart" : "restarts"}`);
  if (report.hintsUsed) parts.push(`${report.hintsUsed} ${report.hintsUsed === 1 ? "hint" : "hints"}`);
  summary.textContent = `Last take: ${parts.join(", ")}`;
  summary.hidden = false;
}

async function togglePause(): Promise<void> {
  const session = run?.demo?.session;
  if (!session || state !== "dark") return;
  if (session.phase === "paused") {
    dark.classList.remove("is-paused"); pausedLabel.hidden = true; pauseButton.textContent = "Pause"; say("Listening");
    await session.resume();
  } else if (session.phase === "listening") {
    dark.classList.add("is-paused"); pausedLabel.hidden = false; pauseButton.textContent = "Resume"; say("Paused");
    await session.pause();
  }
}

let controlsTimer = 0;
function showControls(): void {
  if (state !== "dark") return;
  controls.classList.add("shown");
  dark.classList.remove("idle");
  clearTimeout(controlsTimer);
  controlsTimer = window.setTimeout(() => { controls.classList.remove("shown"); dark.classList.add("idle"); }, 2000);
}

dark.addEventListener("pointermove", showControls);
dark.addEventListener("pointerdown", (event) => {
  showControls();
  if (!controls.contains(event.target as Node)) peek();
});
startButton.addEventListener("click", () => void startDemo());
byId("exit").addEventListener("click", () => void toLight());
byId("restart").addEventListener("click", () => void startOver());
pauseButton.addEventListener("click", () => void togglePause());
addEventListener("keydown", (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  const key = event.key.toLowerCase();
  if (state === "light") {
    if (key === "b" && document.activeElement?.tagName !== "INPUT") { event.preventDefault(); void startDemo(); }
    return;
  }
  const onButton = document.activeElement instanceof HTMLButtonElement;
  if (key === "escape") { event.preventDefault(); void toLight(); }
  else if ((key === " " && !onButton) || key === "h") { event.preventDefault(); peek(); }
  else if (key === "p") void togglePause();
  else if (key === "r") void startOver();
});
addEventListener("resize", () => {
  sparks.resize();
  const current = run;
  if (!current?.demo) return;
  for (const word of current.words) { word.left = word.el.offsetLeft; word.width = word.el.offsetWidth; }
  let caretWord: Word | undefined;
  for (const word of current.words) if (word.index < current.demo.session.liveCursor) caretWord = word;
  glide.target = glideTarget(caretWord, sweep.to);
  kick();
});

declare global { interface Window { startDemo: () => Promise<void>; blackout: { readonly session: DemoRehearsal["session"] | undefined; readonly state: State } } }
window.startDemo = startDemo;
window.blackout = { get session() { return run?.demo?.session; }, get state() { return state; } };

// Other pages edited on the dev server broadcast full reloads; never let one cut off a live take.
import.meta.hot?.on("vite:beforeFullReload", (payload: { path?: string }) => {
  if (run) payload.path = "/__blackout-live-take__.html";
});
