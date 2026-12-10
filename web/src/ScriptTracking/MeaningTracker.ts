import { MatchUnit, ScriptDocument } from "../ScriptModel/index.ts";
import { indices, type Range } from "../Support/Range.ts";
import { graphemes } from "../Support/Text.ts";
import { HeardUnit, Scoring } from "./Aligner.ts";
import { type ExtraWord, type ScriptTracker, TokenStatus, type TrackerEvent, TrackingSnapshot, type TranscriptEvent } from "./Types.ts";

interface Progress {
  sentence: number;
  window: HeardUnit[];
  covered: SentenceResult[];
  matchedUnits: Map<number, number>;
  fillers: ExtraWord[];
  skippedRanges: Range[];
  /** The current sentence has reached its threshold but stays open while the next words finish it. */
  heldOpen: boolean;
  completedAt?: number;
  /** The sentence this attempt started from: the start of the take, or of the drilled range (`restartPass`). */
  passStart: number;
  /** The newest words that didn't help the current sentence; enough of the attempt's first sentence among them is a restart. */
  offTrack: HeardUnit[];
  restarts: Restart[];
}

interface Restart {
  from: number;
  to: number;
  at: number;
}

type SentenceResult = "pending" | "covered" | "skipped";

/** Follows a rehearsal where saying each sentence's point in your own words counts.
 * A sentence is covered once enough of its key words are heard, in any order; skipping ahead to a later
 * sentence marks the ones in between as missed. Saying the attempt's first sentence again is a restart. */
export class MeaningTracker implements ScriptTracker {
  /** How long a sentence held open for its missing key words waits once the speaker goes quiet. */
  static readonly heldOpenSilence = 2;

  private readonly document: ScriptDocument;
  private readonly keyUnits: number[][];
  /** Every unit of each sentence, key or not: a filler word the script itself says is the student's speech. */
  private readonly sentenceUnits: number[][];
  private committed: Progress;
  private volatileUnits: HeardUnit[] = [];
  private reachedEnd = false;
  private trackingSnapshot: TrackingSnapshot;

  constructor(document: ScriptDocument) {
    this.document = Object.assign(Object.create(ScriptDocument.prototype) as ScriptDocument, structuredClone(document));
    this.keyUnits = this.document.sentences.map((sentence) => {
      const tokens = this.document.tokens.slice(sentence.tokenRange.lowerBound, sentence.tokenRange.upperBound);
      const content = tokens.filter((token) => token.isContentWord);
      const chosen = content.length === 0 ? tokens : content;
      const units: number[] = [];
      for (const token of chosen) {
        for (const unit of indices(token.unitRange)) {
          if (!units.includes(unit)) units.push(unit);
        }
      }
      return units;
    });
    this.sentenceUnits = this.document.sentences.map((sentence) => this.document.tokens
      .slice(sentence.tokenRange.lowerBound, sentence.tokenRange.upperBound).flatMap((token) => indices(token.unitRange)));
    this.committed = {
      sentence: 0, window: [], covered: new Array<SentenceResult>(this.document.sentences.length).fill("pending"),
      matchedUnits: new Map(), fillers: [], skippedRanges: [], heldOpen: false, passStart: 0, offTrack: [], restarts: [],
    };
    this.trackingSnapshot = TrackingSnapshot.make(this.document.tokens.length);
  }

  get snapshot(): TrackingSnapshot {
    return TrackingSnapshot.copy(this.trackingSnapshot);
  }

  copy(): MeaningTracker {
    const { document, ...state } = this;
    return Object.assign(Object.create(MeaningTracker.prototype) as MeaningTracker, structuredClone(state), {
      document: Object.assign(Object.create(ScriptDocument.prototype) as ScriptDocument, structuredClone(document)),
    });
  }

  ingest(event: TranscriptEvent): TrackerEvent[] {
    const skippedBefore = this.committed.skippedRanges.length;
    const restartsBefore = this.committed.restarts.length;
    switch (event.kind) {
      case "final": {
        this.volatileUnits = [];
        // Words without timings (Malay's recogniser) take the result's time, so silence can still close a sentence.
        const timed = event.words.map((word) => ({ ...word, start: word.start ?? event.at }));
        for (const unit of HeardUnit.units(timed, this.document.language)) this.consume(unit, this.committed);
        break;
      }
      case "volatile":
        this.volatileUnits = HeardUnit.units(event.words.map((word) => ({ ...word, start: word.start ?? event.at })), this.document.language);
        break;
      case "ended":
        this.volatileUnits = [];
        if (this.committed.heldOpen) {
          this.close(this.committed);
        } else if (this.committed.sentence < this.document.sentences.length) {
          // The take is over, so the newest words are all there is: one key word may show a later sentence.
          const current = this.coverage(this.committed.sentence, this.committed.window);
          this.moveAhead(this.committed, current, 1);
        }
        break;
      case "audioLevel": {
        const last = this.committed.window.at(-1)?.word;
        if (!this.committed.heldOpen || this.volatileUnits.length > 0 || last === undefined
          || !(event.at - (last.end ?? last.start ?? event.at) >= MeaningTracker.heldOpenSilence)) return [];
        this.close(this.committed);
        break;
      }
    }
    const events: TrackerEvent[] = this.committed.restarts.slice(restartsBefore).map(({ from, to, at }) =>
      ({ kind: "restart", fromToken: from, toToken: to, at }));
    for (const tokens of this.committed.skippedRanges.slice(skippedBefore)) {
      events.push({ kind: "skip", tokens: { ...tokens }, at: event.at });
    }
    if (!this.reachedEnd && this.document.sentences.length > 0 && this.committed.sentence >= this.document.sentences.length) {
      this.reachedEnd = true;
      events.push({ kind: "reachedEnd", at: event.at });
    }
    this.trackingSnapshot.events = this.trackingSnapshot.events.concat(structuredClone(events));
    this.refresh(event.at);
    return events;
  }

  reposition(index: number, time: number): void {
    this.move(index, time);
    this.committed.window = [];
  }

  restartPass(index: number, time: number): void {
    this.move(index, time);
    this.committed.passStart = Math.min(this.committed.sentence, Math.max(this.document.sentences.length - 1, 0));
  }

  private move(index: number, time: number): void {
    if (this.committed.heldOpen) this.close(this.committed);
    const clamped = Math.min(Math.max(index, 0), this.document.tokens.length);
    this.committed.sentence = clamped < this.document.tokens.length ? this.document.tokens[clamped]!.sentence : this.document.sentences.length;
    this.committed.offTrack = [];
    this.volatileUnits = [];
    this.reachedEnd = false;
    this.refresh(time);
  }

  // Coverage

  private consume(unit: HeardUnit, progress: Progress, mayRestart = true): void {
    const current = progress.sentence;
    const isKeyWord = current < this.document.sentences.length && this.keyUnits[current]!.some((key) => this.matches(unit, key));
    // A sentence's first word is often heard before the sentence becomes current ("So I built…"), so the next one counts too.
    const inScript = [current, current + 1].some((sentence) => this.sentenceUnits[sentence]?.some((own) => this.document.units[own]!.key === unit.unit.key));
    if (unit.isFiller && !isKeyWord && !inScript) {
      const after = current > 0 ? this.document.sentences[current - 1]!.tokenRange.upperBound - 1 : undefined;
      progress.fillers.push({ word: unit.word, afterToken: after, isFiller: true });
      return;
    }
    if (current >= this.document.sentences.length) return;
    if (mayRestart && !progress.heldOpen && this.restartsAttempt(unit, progress)) {
      this.consume(unit, progress, false);
      return;
    }
    if (progress.heldOpen) {
      const heard = this.heardKeys(current, progress.window);
      if (this.keyUnits[current]!.some((key) => !heard.has(key) && this.matches(unit, key))) {
        progress.window.push(unit);
        if (this.coverage(current, progress.window) >= 1) this.close(progress);
        return;
      }
      this.close(progress);
      this.consume(unit, progress);
      return;
    }
    progress.window.push(unit);
    // Old words leave the window, except those that cover the current sentence's key words: they show it was
    // partly said.
    let excess = progress.window.length - Math.max(24, this.keyUnits[current]!.length * 3);
    if (excess > 0) {
      const keep = new Set(this.heardKeys(current, progress.window).values());
      progress.window = progress.window.filter((_, index) => {
        if (excess > 0 && !keep.has(index)) {
          excess--;
          return false;
        }
        return true;
      });
    }

    const currentCoverage = this.coverage(current, progress.window);
    if (currentCoverage >= this.threshold(current)) {
      if (currentCoverage >= 1) this.close(progress);
      else progress.heldOpen = true;
      return;
    }
    if (progress.window.length < 3) return;
    this.moveAhead(progress, currentCoverage, 2);
  }

  /** Moves on when the newest words clearly cover a later sentence. While the take goes on, one shared key word
   * isn't enough. A partly said current sentence still counts as covered, and so does one in between whose key
   * words were heard; the rest count as missed. */
  private moveAhead(progress: Progress, currentCoverage: number, minimumHits: number): void {
    const current = progress.sentence;
    for (let ahead = current + 1; ahead < Math.min(current + 3, this.document.sentences.length); ahead++) {
      const recent = progress.window.slice(-Math.max(4, this.keyUnits[ahead]!.length * 2));
      const aheadCoverage = this.coverage(ahead, recent);
      if (aheadCoverage < this.threshold(ahead) || aheadCoverage <= currentCoverage || this.heardKeys(ahead, recent).size < minimumHits) continue;
      const partly = currentCoverage >= 0.34;
      this.complete(current, partly ? "covered" : "skipped", partly ? progress.window : [], progress);
      if (!partly) progress.skippedRanges.push(this.document.sentences[current]!.tokenRange);
      for (let between = current + 1; between < ahead; between++) {
        const said = this.coverage(between, progress.window) >= this.threshold(between);
        this.complete(between, said ? "covered" : "skipped", said ? progress.window : [], progress);
        if (!said) progress.skippedRanges.push(this.document.sentences[between]!.tokenRange);
      }
      this.complete(ahead, "covered", recent, progress);
      progress.sentence = ahead + 1;
      const last = recent.at(-1)?.word;
      progress.completedAt = last === undefined ? undefined : last.end ?? last.start ?? 0;
      progress.window = [];
      return;
    }
  }

  /** Whether `unit` shows the speaker starting the attempt again, and if so, goes back to its first sentence: either
   * the attempt's first key word said again while still on the first sentence, or, from a later sentence, enough of
   * the first sentence in words that don't help the current one. Sentences that share words with the first ("We
   * can... We can...") don't count, because those words help the current sentence. */
  private restartsAttempt(unit: HeardUnit, progress: Progress): boolean {
    const current = progress.sentence;
    const first = progress.passStart;
    const firstKey = this.keyUnits[first]?.[0];
    if (first >= this.document.sentences.length || firstKey === undefined) return false;
    const heard = this.heardKeys(current, progress.window);
    if (this.keyUnits[current]!.some((key) => !heard.has(key) && this.matches(unit, key))) {
      progress.offTrack = [];
      return false;
    }
    if (current === first) {
      if (heard.size === 0 || !this.matches(unit, firstKey)) return false;
      this.startAgain(unit, progress);
      return true;
    }
    if (current <= first) return false;
    progress.offTrack = [...progress.offTrack, unit].slice(-Math.max(4, this.keyUnits[first]!.length * 2));
    const firstHits = this.heardKeys(first, progress.offTrack).size;
    if (this.coverage(first, progress.offTrack) < this.threshold(first) || firstHits < Math.min(2, this.keyUnits[first]!.length)) return false;
    const restarted = progress.offTrack.slice(0, -1);
    this.startAgain(restarted[0] ?? unit, progress);
    // The words that started it again belong to the first sentence; `unit` follows them.
    progress.window = restarted;
    return true;
  }

  /** Goes back to the attempt's first sentence; everything from there on is to be said again. */
  private startAgain(unit: HeardUnit, progress: Progress): void {
    const first = progress.passStart;
    const from = this.cursorToken(progress);
    for (let sentence = first; sentence < Math.min(progress.sentence + 1, this.document.sentences.length); sentence++) {
      progress.covered[sentence] = "pending";
      for (const key of this.keyUnits[sentence]!) progress.matchedUnits.delete(key);
    }
    progress.restarts.push({ from, to: this.document.sentences[first]!.tokenRange.lowerBound, at: unit.word.start ?? 0 });
    progress.sentence = first;
    progress.window = [];
    progress.offTrack = [];
    progress.heldOpen = false;
  }

  /** Marks the current sentence covered and moves to the next one. */
  private close(progress: Progress): void {
    this.complete(progress.sentence, "covered", progress.window, progress);
    const last = progress.window.at(-1)?.word;
    if (last !== undefined) progress.completedAt = last.end ?? last.start ?? 0;
    progress.sentence++;
    progress.window = [];
    progress.heldOpen = false;
  }

  private complete(sentence: number, result: SentenceResult, window: HeardUnit[], progress: Progress): void {
    progress.covered[sentence] = result;
    for (const unit of this.keyUnits[sentence]!) progress.matchedUnits.delete(unit);
    for (const [unit, index] of this.heardKeys(sentence, window)) {
      progress.matchedUnits.set(unit, window[index]!.word.start ?? 0);
    }
  }

  /** The sentence's key units heard in `window`, each with the index of the heard unit that covers it. A heard unit
   * covers one key unit at most, so a word said once doesn't stand in for every place the sentence repeats it. */
  private heardKeys(sentence: number, window: HeardUnit[]): Map<number, number> {
    const used = new Set<number>();
    const found = new Map<number, number>();
    for (const key of this.keyUnits[sentence]!) {
      const index = window.findIndex((unit, index) => !used.has(index) && this.matches(unit, key));
      if (index < 0) continue;
      used.add(index);
      found.set(key, index);
    }
    return found;
  }

  private coverage(sentence: number, window: HeardUnit[]): number {
    const units = this.keyUnits[sentence]!;
    if (units.length === 0) return 1;
    return this.heardKeys(sentence, window).size / units.length;
  }

  private threshold(sentence: number): number {
    const count = this.keyUnits[sentence]!.length;
    if (count <= 2) return 1;
    if (count <= 4) return 0.66;
    return 0.6;
  }

  private matches(heard: HeardUnit, unit: number): boolean {
    const expected = this.document.units[unit]!;
    if (MatchUnit.similarity(expected, heard.unit) >= Scoring.matchThreshold) return true;
    if (expected.kind !== "word" || heard.unit.kind !== "word" || this.document.language !== "en") return false;
    return Stem.english(expected.key) === Stem.english(heard.unit.key);
  }

  // Snapshot

  private refresh(time: number): void {
    const live = structuredClone(this.committed);
    for (const unit of this.volatileUnits) this.consume(unit, live);
    const liveCursor = this.cursorToken(live);
    if (liveCursor !== this.trackingSnapshot.liveCursor) this.trackingSnapshot.lastProgressAt = time;
    this.trackingSnapshot.committedStatuses = this.statuses(this.committed);
    this.trackingSnapshot.statuses = this.statuses(live);
    this.trackingSnapshot.tokenTimes = this.document.tokens.map((token) => {
      let earliest: number | undefined;
      for (const unit of indices(token.unitRange)) {
        const time = live.matchedUnits.get(unit);
        if (time !== undefined && (earliest === undefined || time < earliest)) earliest = time;
      }
      return earliest;
    });
    this.trackingSnapshot.cursor = this.cursorToken(this.committed);
    this.trackingSnapshot.confirmedCursor = this.trackingSnapshot.cursor;
    this.trackingSnapshot.confirmedEnd = this.committed.completedAt;
    this.trackingSnapshot.liveCursor = liveCursor;
    this.trackingSnapshot.extraWords = this.committed.fillers;
  }

  /** Key units of the current sentence heard so far. */
  private heardNow(progress: Progress): Set<number> {
    if (progress.sentence >= this.document.sentences.length) return new Set();
    return new Set(this.heardKeys(progress.sentence, progress.window).keys());
  }

  private statuses(progress: Progress): TokenStatus[] {
    const current = this.heardNow(progress);
    const result = new Array<TokenStatus>(this.document.tokens.length).fill(TokenStatus.pending);
    for (const sentence of this.document.sentences) {
      const state = progress.covered[sentence.index];
      for (const index of indices(sentence.tokenRange)) {
        const units = indices(this.document.tokens[index]!.unitRange);
        switch (state) {
          case "covered": result[index] = units.some((unit) => progress.matchedUnits.has(unit)) ? TokenStatus.correct : TokenStatus.approximate; break;
          case "skipped": result[index] = TokenStatus.skipped; break;
          case "pending":
            if (sentence.index === progress.sentence && units.some((unit) => current.has(unit))) result[index] = TokenStatus.correct;
            break;
        }
      }
    }
    return result;
  }

  private cursorToken(progress: Progress): number {
    if (progress.sentence >= this.document.sentences.length) return this.document.tokens.length;
    const current = this.heardNow(progress);
    const sentence = this.document.sentences[progress.sentence]!;
    for (const index of indices(sentence.tokenRange)) {
      const token = this.document.tokens[index]!;
      if (token.isContentWord && !indices(token.unitRange).some((unit) => current.has(unit))) return index;
    }
    return sentence.tokenRange.lowerBound;
  }
}

export const Stem = {
  /** A light suffix stripper so "talks", "talked" and "talking" meet at "talk". */
  english(word: string): string {
    const rules = [
      ["ies", "y", 5], ["ing", "", 6], ["ed", "", 5], ["es", "", 5], ["ly", "", 5], ["s", "", 4],
    ] as const;
    const length = graphemes(word).length;
    for (const [suffix, replacement, minimumLength] of rules) {
      if (length >= minimumLength && word.endsWith(suffix) && !word.endsWith("ss")) return word.slice(0, -suffix.length) + replacement;
    }
    return word;
  },
};
