import { Script, ScriptDocument } from "../../../src/ScriptModel/index.ts";
import { FadeSettings, HintSettings, MasterySnapshot } from "../../../src/Memorise/index.ts";
import { RehearsalSession, type LiveToken, type RehearsalPhase } from "../../../src/Rehearsal/index.ts";
import { TakeMode } from "../../../src/RehearsalAnalysis/index.ts";
import { HeardWord, TokenStatus, type TranscriptEvent } from "../../../src/ScriptTracking/index.ts";
import { ContextualStrings } from "../../../src/SpeechIO/index.ts";
import { DemoSpeechSource } from "../backend/DemoSpeechSource.ts";
import { motionPreferences } from "../motion/preferences.ts";
import { scriptBlocks, type ScriptSession } from "../script/ScriptView.tsx";

function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) | 0;
    let t = Math.imul(state ^ state >>> 15, state | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
function spoken(document: ScriptDocument, blackout = false) {
  const blocks = scriptBlocks(document);
  const opening = blocks.filter((block, i) => block.kind === "paragraph" && (
    blackout ? blocks.slice(0, i).filter(item => item.kind === "paragraph").length < 2 :
      blocks.slice(0, i).filter(item => item.kind === "heading").length <= 1));
  return opening.flatMap(block => block.kind === "paragraph" ? block.parts.flatMap(part => part.kind === "word" ? [part] : []) : []);
}
function cadence(document: ScriptDocument, seed: number, blackout = false) {
  const words = spoken(document, blackout), rng = random(seed);
  const morning = words.findIndex(word => word.spoken.toLowerCase() === "morning");
  const miss = morning >= 0 ? morning : Math.min(words.length - 1, 1 + Math.floor(rng() * Math.max(1, words.length - 2)));
  return words.map((word, i) => ({
    index: word.index, text: word.spoken, heard: i === miss ? morning >= 0 ? "afternoon" : "something" : word.spoken,
    gap: 1000 / 3.2 * (.8 + rng() * .4) + (/[.,?!;:。！？；，]$/u.test(word.text) ? 320 : 0),
  }));
}
export class WorkspaceDemoSession implements ScriptSession {
  tokens: LiveToken[];
  liveCursor = -1;
  phase: RehearsalPhase = "ready";
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private meter: ReturnType<typeof setTimeout> | undefined;
  private readonly document: ScriptDocument;
  private readonly seed: number;
  constructor(document: ScriptDocument, seed: number) {
    this.document = document; this.seed = seed;
    this.tokens = document.tokens.map(token => ({index: token.index, status: TokenStatus.pending, visibility: "shown"}));
  }
  subscribe(listener: () => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  private notify() { for (const listener of [...this.listeners]) listener(); }
  start({onLevel, onMiss, onDone}: {onLevel: (levels: number[]) => void; onMiss: (text: string) => void; onDone: (said: number, wrong: number) => void}) {
    const words = cadence(this.document, this.seed), meterRng = random(this.seed ^ 0xABCDEF);
    let i = 0, said = 0, wrong = 0, pending: string | undefined, started = performance.now(), gap = 1;
    this.phase = "listening";
    const tick = () => {
      if (this.phase !== "listening") return;
      if (pending !== undefined) { onMiss(pending); pending = undefined; }
      const word = words[i++];
      if (!word) {
        this.phase = "finished"; this.liveCursor = -1; this.notify();
        this.timer = setTimeout(() => onDone(said, wrong), motionPreferences.reduced ? 120 : 420); return;
      }
      const missed = word.heard !== word.text;
      this.tokens[word.index] = {index: word.index, visibility: "shown", status: missed ? TokenStatus.substituted(word.heard) : TokenStatus.correct};
      if (missed) { wrong++; pending = word.text; } else said++;
      this.liveCursor = word.index; this.notify();
      started = performance.now(); gap = word.gap;
      this.timer = setTimeout(tick, gap);
    };
    const meter = () => {
      if (this.phase !== "listening") return;
      const progress = Math.min(1, (performance.now() - started) / gap);
      const level = .1 + .8 * (1 - progress) ** 2;
      onLevel(Array.from({length: 5}, () => Math.max(0, Math.min(1, level + (meterRng() - .5) * .16))));
      this.meter = setTimeout(meter, 80);
    };
    tick(); this.meter = setTimeout(meter, 80);
  }
  stop() {
    clearTimeout(this.timer); clearTimeout(this.meter);
    this.phase = "finished";
  }
}

export function blackoutSession(document: ScriptDocument, seed: number) {
  const paragraphs = scriptBlocks(document).filter(block => block.kind === "paragraph").slice(0, 2);
  const script = Script.make({title: "Science fair pitch", body: paragraphs.map(block => block.text).join(" "), language: document.language});
  const excerpt = new ScriptDocument(script);
  let at = 0;
  const events: TranscriptEvent[] = [];
  for (const word of cadence(excerpt, seed, true)) {
    events.push({kind: "audioLevel", level: .55, at}, {kind: "final", words: [HeardWord.make(word.heard, at, at + .1, .98)], at});
    at += word.gap / 1000;
  }
  events.push({kind: "audioLevel", level: 0, at}, {kind: "ended", at});
  return new RehearsalSession({
    script, document: excerpt, mode: TakeMode.fullRun, mastery: MasterySnapshot.fresh(excerpt),
    fade: FadeSettings.make({cleanRoundsToInitial: 0, cleanRoundsToHidden: 0}),
    hints: HintSettings.make({enabled: false}), speech: new DemoSpeechSource(events), recordingFileName: undefined,
    contextualStrings: ContextualStrings.from(excerpt),
  });
}
