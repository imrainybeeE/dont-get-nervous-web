import type { ScriptDocument } from "../ScriptModel/index.ts";
import { HintLevel, type HintRecord, type HintSettings, type Visibility } from "./Types.ts";

/** Decides when a stuck speaker gets a hint for the word they are on: first its first letter, then the whole word.
 * A stuck period lasts while the live cursor stays on one word; each hint level appears at most once in it. */
export class HintScheduler {
  readonly settings: Readonly<HintSettings>;
  private activeHint: HintRecord | undefined;
  private history: HintRecord[] = [];

  /** A word after a stage direction waits this many times longer for its hint, while the speaker acts it out. */
  static readonly afterCueMultiplier = 4;

  private readonly sentenceStarts: ReadonlySet<number>;
  /** For each word from just after a stage direction up to its first content word, the first of those words.
   * Meaning mode waits on that content word, not on the function word before it. */
  private readonly afterCueRuns: ReadonlyMap<number, number>;
  private stuckToken: number | undefined;
  private previousStuckToken: number | undefined;
  private givenLevel: HintLevel | undefined;

  constructor(document: ScriptDocument, settings: HintSettings) {
    this.settings = Object.freeze({ ...settings });
    this.sentenceStarts = new Set(document.sentences.map((sentence) => sentence.tokenRange.lowerBound));
    const runs = new Map<number, number>();
    for (const start of document.tokensAfterCues) {
      const sentence = document.tokens[start]!.sentence;
      for (let index = start; index < document.tokens.length; index++) {
        const token = document.tokens[index]!;
        if (token.sentence !== sentence) break;
        runs.set(token.index, start);
        if (token.isContentWord) break;
      }
    }
    this.afterCueRuns = runs;
  }

  /** The hint on screen now; cleared when the speaker moves on. */
  get active(): HintRecord | undefined {
    return this.activeHint === undefined ? undefined : { ...this.activeHint };
  }

  /** Every hint given in this take, in order. */
  get records(): HintRecord[] { return this.history.map((record) => ({ ...record })); }

  copy(): HintScheduler {
    // The lookup tables are fixed at initialization.
    const copied = Object.assign(Object.create(HintScheduler.prototype) as HintScheduler, this);
    copied.activeHint = this.active;
    copied.history = this.records;
    return copied;
  }

  /** Call regularly while listening. Returns the hint that fires now, if any. */
  update(now: number, liveCursor: number, lastProgressAt: number | undefined, visibility: readonly Visibility[]): HintRecord | undefined {
    this.follow(liveCursor);
    const visible = visibility[liveCursor];
    if (!this.settings.enabled || visible === undefined || visible === "shown") return undefined;
    const level = this.nextLevel(visible);
    if (level === undefined) return undefined;
    const multiplier = this.isWaitingOutACue ? HintScheduler.afterCueMultiplier
      : this.sentenceStarts.has(liveCursor) ? this.settings.sentenceEndMultiplier : 1;
    const firstHintDelay = this.settings.initialDelay * multiplier;
    const due = this.givenLevel === undefined ? firstHintDelay : firstHintDelay + this.settings.fullDelay;
    if (!(now - (lastProgressAt ?? 0) >= due)) return undefined;
    return this.give(level, liveCursor, now, false);
  }

  /** The speaker asked for help: give the next level straight away. */
  manualHint(now: number, liveCursor: number, visibility: readonly Visibility[]): HintRecord | undefined {
    this.follow(liveCursor);
    const visible = visibility[liveCursor];
    if (visible === undefined || visible === "shown") return undefined;
    const level = this.nextLevel(visible);
    return level === undefined ? undefined : this.give(level, liveCursor, now, true);
  }

  private nextLevel(visibility: Visibility): HintLevel | undefined {
    switch (this.givenLevel) {
      case undefined: return visibility === "initial" ? HintLevel.full : HintLevel.initial;
      case HintLevel.initial: return HintLevel.full;
      case HintLevel.full: return undefined;
    }
  }

  /** The speaker is on the first word to say after a stage direction, and hasn't said anything past the direction yet. */
  private get isWaitingOutACue(): boolean {
    if (this.stuckToken === undefined) return false;
    const start = this.afterCueRuns.get(this.stuckToken);
    return start !== undefined && (this.previousStuckToken ?? -1) < start;
  }

  private follow(liveCursor: number): void {
    if (liveCursor === this.stuckToken) return;
    this.previousStuckToken = this.stuckToken;
    this.stuckToken = liveCursor;
    this.givenLevel = undefined;
    this.activeHint = undefined;
  }

  private give(level: HintLevel, token: number, time: number, manual: boolean): HintRecord {
    const record = { tokenIndex: token, level, at: time, manual };
    this.givenLevel = level;
    this.activeHint = record;
    this.history.push(record);
    return { ...record };
  }
}
