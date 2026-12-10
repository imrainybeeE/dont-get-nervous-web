import { isFunctionWord, ScriptDocument } from "../ScriptModel/index.ts";
import { contains, indices, isEmpty, range, type Range } from "../Support/Range.ts";
import { Aligner, AlignOp, AlignmentPath, HeardUnit } from "./Aligner.ts";
import { type ExtraWord, type HeardWord, type ScriptTracker, TokenStatus, type TrackerEvent, TrackingSnapshot, type TranscriptEvent } from "./Types.ts";

type UnitResult =
  | { kind: "pending" | "unclear" | "skipped" }
  | { kind: "matched"; similarity: number }
  | { kind: "substituted"; heard: string };

interface UnitState {
  result: UnitResult;
  pass: number;
  time?: number;
}

interface ConfirmedReach {
  unit: number;
  end: number | undefined;
  words: number;
}

/** Follows a word-for-word rehearsal. Confirmed speech is committed once later words back it up;
 * live speech is aligned on top of that for display only. */
export class VerbatimTracker implements ScriptTracker {
  private readonly document: ScriptDocument;
  private aligner: Aligner;
  private states: UnitState[];
  /** Bumped by `reposition`, `restartPass` and a committed restart; results from an earlier pass are overwritten
   * freely, so the latest reading of a stretch is the one graded. */
  private pass = 0;
  private cursorUnit = 0;
  /** Confirmed words not yet committed. Kept as words so a number said across two results stays one unit. */
  private pendingFinalWords: HeardWord[] = [];
  private pendingSince: number | undefined;
  private volatileWords: HeardWord[] = [];
  /** After the speaker taps a word, recognised speech that ended before the tap belongs to the old position. */
  private ignoreSpeechEndingBefore: number | undefined;
  private lastCommittedEnd: number | undefined;
  /** How many of `pendingFinalWords` lead up to `snapshot.confirmedCursor`. */
  private confirmedWords = 0;
  private reachedEnd = false;
  private trackingSnapshot: TrackingSnapshot;

  constructor(document: ScriptDocument) {
    this.document = Object.assign(Object.create(ScriptDocument.prototype) as ScriptDocument, structuredClone(document));
    this.aligner = new Aligner(this.document);
    this.states = this.document.units.map(() => ({ result: { kind: "pending" }, pass: 0 }));
    this.trackingSnapshot = TrackingSnapshot.make(this.document.tokens.length);
  }

  get snapshot(): TrackingSnapshot {
    return TrackingSnapshot.copy(this.trackingSnapshot);
  }

  copy(): VerbatimTracker {
    const { document, aligner, ...state } = this;
    return Object.assign(Object.create(VerbatimTracker.prototype) as VerbatimTracker, structuredClone(state), {
      document: Object.assign(Object.create(ScriptDocument.prototype) as ScriptDocument, structuredClone(document)),
      aligner: aligner.copy(),
    });
  }

  ingest(event: TranscriptEvent): TrackerEvent[] {
    switch (event.kind) {
      case "final": {
        const { words, at } = event;
        this.volatileWords.splice(0, Math.min(words.length, this.volatileWords.length));
        const kept = words.filter((word) => {
          const cutoff = this.ignoreSpeechEndingBefore;
          const end = word.end ?? word.start;
          return cutoff === undefined || end === undefined || end > cutoff;
        });
        if (this.pendingFinalWords.length === 0 && kept.length > 0) this.pendingSince = at;
        this.pendingFinalWords = this.pendingFinalWords.concat(kept.map((word) => ({ ...word })));
        return this.update(at, false);
      }
      case "volatile":
        this.volatileWords = event.words.map((word) => ({ ...word, start: word.start ?? event.at }));
        return this.update(event.at, false);
      case "ended":
        this.volatileWords = [];
        return this.update(event.at, true);
      case "audioLevel":
        return [];
    }
  }

  reposition(index: number, time: number): void {
    if (this.pendingFinalWords.length > 0) {
      this.volatileWords = [];
      this.update(time, true);
    }
    this.move(index, time, []);
    this.ignoreSpeechEndingBefore = time;
  }

  restartPass(index: number, time: number): void {
    const later = this.pendingFinalWords.slice(this.confirmedWords);
    if (this.confirmedWords > 0) {
      this.pendingFinalWords.length -= later.length;
      this.volatileWords = [];
      this.update(time, true);
    }
    this.move(index, time, later);
  }

  private move(index: number, time: number, later: HeardWord[]): void {
    this.cursorUnit = this.unitPosition(index);
    this.pass++;
    this.pendingFinalWords = later;
    this.pendingSince = later.length === 0 ? undefined : time;
    this.volatileWords = [];
    this.lastCommittedEnd = time;
    this.confirmedWords = 0;
    this.reachedEnd = this.cursorUnit >= this.document.units.length && this.document.units.length > 0;
    this.refreshSnapshot(this.states, this.cursorUnit, time);
  }

  // Updating

  private update(time: number, ending: boolean): TrackerEvent[] {
    const events: TrackerEvent[] = [];
    let heard = HeardUnit.units(this.pendingFinalWords.concat(this.volatileWords), this.document.language);
    let path = heard.length === 0 ? undefined : this.aligner.align(heard, this.cursorUnit);

    // A commit stops at a restart, so the stretch before it settles first and a drill sees where that attempt
    // ended. When speech ends, everything commits.
    do {
      const finals = this.finalPrefixCount(heard);
      const committed = path;
      if (committed === undefined || finals === 0 || !this.shouldCommit(committed, finals, heard.length - finals, ending, time - (this.pendingSince ?? time))) break;
      const count = VerbatimTracker.unitsBeforeRestart(committed, finals);
      const split = VerbatimTracker.splitIndex(committed, count);
      const committedStates = structuredClone(this.states);
      const outcome = this.apply(committed.ops.slice(0, split), heard, committedStates, time, true);
      this.states = committedStates;
      this.pass = outcome.pass;
      events.push(...outcome.events);
      this.trackingSnapshot.extraWords = this.trackingSnapshot.extraWords.concat(outcome.extras);
      this.cursorUnit = committed.positionAfterHeard[count]!;
      let latest: number | undefined;
      for (const unit of heard.slice(0, count)) {
        const end = unit.word.end ?? unit.word.start;
        if (end !== undefined && (latest === undefined || end > latest)) latest = end;
      }
      this.lastCommittedEnd = latest ?? this.lastCommittedEnd;
      this.pendingFinalWords.splice(0, heard[count - 1]!.sourceWords.upperBound);
      this.pendingSince = this.pendingFinalWords.length === 0 ? undefined : time;
      heard = HeardUnit.units(this.pendingFinalWords.concat(this.volatileWords), this.document.language);
      path = heard.length === 0 ? undefined : this.aligner.align(heard, this.cursorUnit);
    } while (ending);

    if (!this.reachedEnd && this.document.units.length > 0 && this.cursorUnit >= this.document.units.length) {
      this.reachedEnd = true;
      events.push({ kind: "reachedEnd", at: time });
    }

    const display = structuredClone(this.states);
    let liveUnit = this.cursorUnit;
    if (path !== undefined) {
      this.apply(path.ops, heard, display, time, false);
      liveUnit = AlignmentPath.end(path);
    }
    const waitingFinals = this.finalPrefixCount(heard);
    const reach = this.confirmedReach(heard, path, waitingFinals, time);
    this.confirmedWords = reach.words;
    this.trackingSnapshot.events = this.trackingSnapshot.events.concat(structuredClone(events));
    this.refreshSnapshot(display, liveUnit, time, reach);
    return events;
  }

  private finalPrefixCount(heard: HeardUnit[]): number {
    const firstVolatile = heard.findIndex((unit) => unit.sourceWords.upperBound > this.pendingFinalWords.length);
    return firstVolatile < 0 ? heard.length : firstVolatile;
  }

  /** How far confirmed speech reaches, how many waiting words lead up to there, and when the last of them ended.
   * Words after the last one that matches its place can't extend the reach: until a later word fits the script,
   * they could be a slip, an ad-lib or the start of a restart. */
  private confirmedReach(heard: HeardUnit[], path: AlignmentPath | undefined, waiting: number, time: number): ConfirmedReach {
    let reach: ConfirmedReach = { unit: this.cursorUnit, end: this.lastCommittedEnd, words: 0 };
    let lastMatch = -1;
    if (path === undefined) return reach;
    for (const op of path.ops) {
      if (op.kind === "match" && op.heard < waiting) lastMatch = Math.max(lastMatch, op.heard);
    }
    for (let index = 1; index <= lastMatch + 1; index++) {
      const position = path.positionAfterHeard[index]!;
      if (position <= reach.unit) continue;
      const unit = heard[index - 1]!;
      reach = { unit: position, end: unit.word.end ?? unit.word.start ?? time, words: unit.sourceWords.upperBound };
    }
    return reach;
  }

  /** Confirmed words wait for context before they count: an ad-lib or a single stray word could line up
   * with the wrong place, and the next words usually settle it. */
  private shouldCommit(path: AlignmentPath, finals: number, volatile: number, ending: boolean, waited: number): boolean {
    if (ending || finals >= 24 || waited >= 10) return true;
    const heardOps = path.ops.filter((op) => AlignOp.heardIndex(op) !== undefined);
    const volatileMatches = heardOps.filter((op) => op.kind === "match" && op.heard >= finals).length;
    if (volatileMatches >= 2) return true;
    if (volatile !== 0) return false;
    const finalOps = path.ops.slice(0, VerbatimTracker.splitIndex(path, finals));
    const clean = finalOps.every((op) => op.kind === "match");
    if (clean) return true;
    const lastTwo = heardOps.slice(-2);
    return lastTwo.length === 2 && lastTwo.every((op) => op.kind === "match");
  }

  /** How many of the final units to commit: those before the first restart, if it comes after at least one of them. */
  private static unitsBeforeRestart(path: AlignmentPath, finals: number): number {
    const jump = path.ops.findIndex((op) => op.kind === "jump" && op.to < op.from);
    if (jump < 0) return finals;
    for (const op of path.ops.slice(jump)) {
      const next = AlignOp.heardIndex(op);
      if (next !== undefined) return next > 0 ? Math.min(next, finals) : finals;
    }
    return finals;
  }

  private static splitIndex(path: AlignmentPath, finals: number): number {
    return path.ops.findLastIndex((op) => AlignOp.heardIndex(op) === finals - 1) + 1;
  }

  /** Applies alignment ops to unit states. When committing, also records extra words and returns tracker events. */
  private apply(ops: AlignOp[], heard: HeardUnit[], target: UnitState[], time: number, committing: boolean): { events: TrackerEvent[]; extras: ExtraWord[]; pass: number } {
    const events: TrackerEvent[] = [];
    const extras: ExtraWord[] = [];
    const skipped: number[] = [];
    let pass = this.pass;

    const record = (unit: number, result: UnitResult, at: number | undefined): void => {
      const current = target[unit]!;
      const isNewPass = current.pass < pass;
      if (current.result.kind === "matched" && (result.kind === "substituted" || result.kind === "unclear" || result.kind === "skipped") && !isNewPass) return;
      target[unit] = { result, pass, time: at ?? current.time };
    };

    const forgiven = this.forgivenDeletions(ops);
    for (const op of ops) {
      switch (op.kind) {
        case "match":
          record(op.unit, { kind: "matched", similarity: op.similarity }, heard[op.heard]!.word.start ?? time);
          break;
        case "substitute": {
          const heardUnit = heard[op.heard]!;
          const expectedIsSmall = !this.document.tokens[this.document.units[op.unit]!.sourceRange.lowerBound]!.isContentWord;
          const heardIsSmall = isFunctionWord(this.document.language, heardUnit.unit.key);
          const recogniserSlip = HeardUnit.isLowConfidence(heardUnit) || (expectedIsSmall && heardIsSmall);
          const result: UnitResult = recogniserSlip ? { kind: "unclear" } : { kind: "substituted", heard: heardUnit.word.text };
          record(op.unit, result, heardUnit.word.start ?? time);
          break;
        }
        case "delete":
          if (target[op.unit]!.result.kind === "pending" || target[op.unit]!.pass < pass) {
            if (forgiven.has(op.unit)) {
              target[op.unit] = { result: { kind: "unclear" }, pass };
            } else {
              target[op.unit] = { result: { kind: "skipped" }, pass };
              skipped.push(op.unit);
            }
          }
          break;
        case "jump":
          if (op.to > op.from) {
            for (let unit = op.from; unit < op.to; unit++) {
              if (target[unit]!.result.kind === "pending" || target[unit]!.pass < pass) {
                target[unit] = { result: { kind: "skipped" }, pass };
                skipped.push(unit);
              }
            }
          } else {
            pass++;
            if (committing) events.push({ kind: "restart", fromToken: this.tokenIndex(op.from), toToken: this.tokenIndex(op.to), at: time });
          }
          break;
        case "insert":
          if (committing) {
            const after = op.position > 0 ? this.document.units[op.position - 1]!.sourceRange.upperBound - 1 : undefined;
            const unit = heard[op.heard]!;
            extras.push({ word: unit.word, afterToken: after, isFiller: unit.isFiller });
          }
          break;
      }
    }

    if (committing) {
      for (const skippedRange of VerbatimTracker.contiguousRanges(skipped.sort((left, right) => left - right))) {
        const first = this.document.units[skippedRange.lowerBound]!.sourceRange.lowerBound;
        const last = this.document.units[skippedRange.upperBound - 1]!.sourceRange.upperBound;
        events.push({ kind: "skip", tokens: range(first, last), at: time });
      }
    }
    return { events, extras, pass };
  }

  /** Recognisers often drop short function words ("a", "the", "of") the speaker did say. A lone missing
   * function word between two matched words is treated as unclear rather than held against the speaker. */
  private forgivenDeletions(ops: AlignOp[]): Set<number> {
    const result = new Set<number>();
    for (const [index, op] of ops.entries()) {
      if (op.kind !== "delete" || this.document.tokens[this.document.units[op.unit]!.sourceRange.lowerBound]!.isContentWord
        || ops[index + 1]?.kind !== "match") continue;
      let leftMatched: boolean;
      if (index > 0) {
        leftMatched = ops[index - 1]!.kind === "match";
      } else {
        // The word before was committed with an earlier result.
        const previous = op.unit > 0 ? this.states[op.unit - 1]! : undefined;
        leftMatched = previous?.pass === this.pass && previous.result.kind === "matched";
      }
      if (leftMatched) result.add(op.unit);
    }
    return result;
  }

  // Snapshot

  private refreshSnapshot(display: UnitState[], liveUnit: number, time: number, confirmed?: ConfirmedReach): void {
    const live = this.tokenIndex(liveUnit);
    if (live > this.trackingSnapshot.liveCursor) this.trackingSnapshot.lastProgressAt = time;
    const committed = VerbatimTracker.tokenResults(this.states, this.document);
    const shown = VerbatimTracker.tokenResults(display, this.document);
    this.trackingSnapshot.committedStatuses = committed.statuses;
    this.trackingSnapshot.statuses = shown.statuses;
    this.trackingSnapshot.tokenTimes = shown.times;
    this.trackingSnapshot.cursor = this.tokenIndex(this.cursorUnit);
    this.trackingSnapshot.confirmedCursor = this.tokenIndex(confirmed?.unit ?? this.cursorUnit);
    this.trackingSnapshot.confirmedEnd = confirmed?.end ?? this.lastCommittedEnd;
    this.trackingSnapshot.liveCursor = live;
  }

  static tokenResults(states: UnitState[], document: ScriptDocument): { statuses: TokenStatus[]; times: (number | undefined)[] } {
    const statuses: TokenStatus[] = [];
    const times: (number | undefined)[] = [];
    for (const token of document.tokens) {
      const results = indices(token.unitRange).map((unit) => states[unit]!);
      let earliest: number | undefined;
      for (const result of results) {
        if (result.time !== undefined && (earliest === undefined || result.time < earliest)) earliest = result.time;
      }
      times.push(earliest);
      statuses.push(VerbatimTracker.status(results.map((state) => state.result)));
    }
    const lastSaid = statuses.findLastIndex((status) => status.kind !== "pending");
    for (let index = 0; index < lastSaid; index++) {
      if (isEmpty(document.tokens[index]!.unitRange)) statuses[index] = TokenStatus.correct;
    }
    return { statuses, times };
  }

  private static status(results: UnitResult[]): TokenStatus {
    if (results.length === 0) return TokenStatus.pending;
    if (results.every((result) => result.kind === "pending")) return TokenStatus.pending;
    for (const result of results) {
      if (result.kind === "substituted") return TokenStatus.substituted(result.heard);
    }
    if (results.some((result) => result.kind === "skipped")) return TokenStatus.skipped;
    const similarities = results.flatMap((result) => result.kind === "matched" ? [result.similarity] : []);
    if (similarities.length === results.length) {
      return similarities.every((sim) => sim >= 0.999) ? TokenStatus.correct : TokenStatus.approximate;
    }
    if (similarities.length > 0) return TokenStatus.approximate;
    if (results.some((result) => result.kind === "unclear")) return TokenStatus.unclear;
    return TokenStatus.pending;
  }

  private tokenIndex(unit: number): number {
    return unit < this.document.units.length ? this.document.units[unit]!.sourceRange.lowerBound : this.document.tokens.length;
  }

  private unitPosition(index: number): number {
    if (index >= this.document.tokens.length) return this.document.units.length;
    for (const token of this.document.tokens.slice(Math.max(index, 0))) {
      if (!isEmpty(token.unitRange)) return token.unitRange.lowerBound;
    }
    return this.document.units.length;
  }

  private static contiguousRanges(sorted: number[]): Range[] {
    const ranges: Range[] = [];
    for (const value of sorted) {
      const last = ranges.at(-1);
      if (last !== undefined && last.upperBound === value) {
        ranges[ranges.length - 1] = range(last.lowerBound, value + 1);
      } else if (last === undefined || !contains(last, value)) {
        ranges.push(range(value, value + 1));
      }
    }
    return ranges;
  }
}
