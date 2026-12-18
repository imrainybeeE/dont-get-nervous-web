import { MatchUnit, type ScriptDocument, type ScriptLanguage, Unitizer, WordTokenizer } from "../ScriptModel/index.ts";
import { range, type Range } from "../Support/Range.ts";
import { FillerWords, type HeardWord } from "./Types.ts";

/** A recognised unit with the word it came from. */
export interface HeardUnit {
  unit: MatchUnit;
  word: HeardWord;
  isFiller: boolean;
  /** Indices of the heard words this unit came from. */
  sourceWords: Range;
}

export const HeardUnit = {
  isLowConfidence(heard: HeardUnit): boolean {
    return (heard.word.confidence ?? 1) < 0.5;
  },
  /** Units for a run of heard words, unitised together so a number said across several words stays one unit. */
  units(words: readonly HeardWord[], language: ScriptLanguage): HeardUnit[] {
    const texts: string[] = [];
    const owners: number[] = [];
    const fillers: boolean[] = [];
    for (const [index, word] of words.entries()) {
      for (const span of WordTokenizer.words(word.text, language)) {
        texts.push(span.text);
        owners.push(index);
        fillers.push(FillerWords.isFiller(span.text, language));
      }
    }
    return Unitizer.units(texts, language).map((unit) => {
      const first = owners[unit.sourceRange.lowerBound]!;
      const last = owners[unit.sourceRange.upperBound - 1]!;
      return { unit, word: { ...words[first]! }, isFiller: fillers[unit.sourceRange.lowerBound]!, sourceWords: range(first, last + 1) };
    });
  },
};

export type AlignOp =
  | { kind: "match"; heard: number; unit: number; similarity: number }
  | { kind: "substitute"; heard: number; unit: number }
  /** A heard unit with no script counterpart, heard while the script position was `position`. */
  | { kind: "insert"; heard: number; position: number }
  | { kind: "delete"; unit: number }
  | { kind: "jump"; from: number; to: number };

export const AlignOp = {
  heardIndex(op: AlignOp): number | undefined {
    switch (op.kind) {
      case "match":
      case "substitute":
      case "insert": return op.heard;
      case "delete":
      case "jump": return undefined;
    }
  },
};

export interface AlignmentPath {
  ops: AlignOp[];
  /** Script position (next expected unit) right after each heard unit was consumed; index 0 is the start. */
  positionAfterHeard: number[];
  score: number;
}

export const AlignmentPath = {
  end(path: AlignmentPath): number {
    return path.positionAfterHeard.at(-1) ?? 0;
  },
};

/** Lines up heard units with script units by dynamic programming over the whole script.
 *
 * Rows are heard units, columns are script positions. Reading on scores well; skipping ahead or going back
 * costs more the further it jumps, so a jump only wins when several following words agree with it. */
export class Aligner {
  private readonly units: readonly MatchUnit[];
  private readonly deletionCost: number[];
  private readonly keyIndexOfUnit: number[];
  private readonly distinctUnits: MatchUnit[];
  private similarityCache = new Map<string, Map<number, number>>();

  constructor(document: ScriptDocument) {
    this.units = structuredClone(document.units);
    this.deletionCost = this.units.map((unit) =>
      document.tokens[unit.sourceRange.lowerBound]!.isContentWord ? Scoring.deleteContent : Scoring.deleteFunction);
    const indexOfKey = new Map<string, number>();
    const distinct: MatchUnit[] = [];
    const keyIndex: number[] = [];
    for (const unit of this.units) {
      const cacheKey = Aligner.cacheKey(unit);
      const existing = indexOfKey.get(cacheKey);
      if (existing !== undefined) {
        keyIndex.push(existing);
      } else {
        indexOfKey.set(cacheKey, distinct.length);
        keyIndex.push(distinct.length);
        distinct.push(unit);
      }
    }
    this.keyIndexOfUnit = keyIndex;
    this.distinctUnits = distinct;
  }

  copy(): Aligner {
    // structuredClone copies the arrays and nested Maps, but not the class prototype.
    return Object.assign(Object.create(Aligner.prototype) as Aligner, structuredClone(this));
  }

  align(heard: readonly HeardUnit[], cursor: number): AlignmentPath {
    const unitCount = this.units.length;
    const rows = heard.length;
    const cols = unitCount + 1;
    const start = Math.min(Math.max(cursor, 0), unitCount);
    const score = new Float64Array((rows + 1) * cols).fill(-Infinity);
    const back = new Uint8Array((rows + 1) * cols).fill(Step.none);
    const jumpSource = new Int32Array((rows + 1) * cols).fill(-1);

    score[start] = 0;
    back[start] = Step.start;
    this.relax(0, cols, score, back, jumpSource);

    for (let rowIndex = 1; rowIndex <= rows; rowIndex++) {
      const heardUnit = heard[rowIndex - 1]!;
      const sims = this.similarities(heardUnit.unit);
      const insertion = this.insertionCost(heardUnit, rowIndex >= 2 ? heard[rowIndex - 2] : undefined);
      const mismatch = HeardUnit.isLowConfidence(heardUnit) ? Scoring.substituteUnsure : Scoring.substitute;
      const row = rowIndex * cols;
      const previous = (rowIndex - 1) * cols;
      for (let column = 0; column <= unitCount; column++) {
        let best = -Infinity;
        let step: number = Step.none;
        const up = score[previous + column]!;
        if (up > -Infinity) {
          best = up + insertion;
          step = Step.insert;
        }
        if (column >= 1) {
          const diagonal = score[previous + column - 1]!;
          if (diagonal > -Infinity) {
            const sim = sims.get(this.keyIndexOfUnit[column - 1]!) ?? 0;
            const value = diagonal + Scoring.pair(sim, mismatch);
            if (value > best) {
              best = value;
              step = Step.diagonal;
            }
          }
        }
        // One heard word that spells a dotted abbreviation's letters: "PM" for "p.m.", "US" for "U.S.".
        const letters = this.spelledLength(heardUnit.unit, column);
        if (letters > 0) {
          const before = score[previous + column - letters]!;
          if (before > -Infinity && before + Scoring.exact * letters > best) {
            best = before + Scoring.exact * letters;
            step = Step.spell;
            jumpSource[row + column] = letters;
          }
        }
        score[row + column] = best;
        back[row + column] = step;
      }
      this.relax(rowIndex, cols, score, back, jumpSource);
    }

    const lastRow = rows * cols;
    let endColumn = start;
    let bestEnd = -Infinity;
    for (let column = 0; column <= unitCount; column++) {
      if (score[lastRow + column]! > bestEnd) {
        bestEnd = score[lastRow + column]!;
        endColumn = column;
      }
    }

    const ops: AlignOp[] = [];
    const positions = new Array<number>(rows + 1).fill(start);
    let rowIndex = rows;
    let column = endColumn;
    let steps = 0;
    backtrack: while (steps <= (rows + 1) * cols) {
      steps++;
      const index = rowIndex * cols + column;
      switch (back[index]!) {
        case Step.start:
        case Step.none:
          break backtrack;
        case Step.diagonal: {
          positions[rowIndex] = column;
          const heardIndex = rowIndex - 1;
          const unit = column - 1;
          const sim = this.similarities(heard[heardIndex]!.unit).get(this.keyIndexOfUnit[unit]!) ?? 0;
          ops.push(sim >= Scoring.matchThreshold
            ? { kind: "match", heard: heardIndex, unit, similarity: sim }
            : { kind: "substitute", heard: heardIndex, unit });
          rowIndex--;
          column--;
          break;
        }
        case Step.spell: {
          positions[rowIndex] = column;
          const letters = jumpSource[index]!;
          for (let unit = column - 1; unit >= column - letters; unit--) ops.push({ kind: "match", heard: rowIndex - 1, unit, similarity: 1 });
          rowIndex--;
          column -= letters;
          break;
        }
        case Step.insert:
          positions[rowIndex] = column;
          ops.push({ kind: "insert", heard: rowIndex - 1, position: column });
          rowIndex--;
          break;
        case Step.delete:
          ops.push({ kind: "delete", unit: column - 1 });
          column--;
          break;
        case Step.jump: {
          const from = jumpSource[index]!;
          ops.push({ kind: "jump", from, to: column });
          column = from;
          break;
        }
      }
    }
    ops.reverse();
    return { ops, positionAfterHeard: positions, score: bestEnd };
  }

  /** How many one-letter units ending at `column` the heard word spells (2 to 4), or 0. The script's tokenizer splits
   *  "p.m." into "p" and "m", and stored takes index into those tokens, so a recogniser's "PM" has to cover both. */
  private spelledLength(heard: MatchUnit, column: number): number {
    if (heard.kind !== "word" || !/^\p{L}{2,4}$/u.test(heard.key)) return 0;
    const letters = [...heard.key];
    if (column < letters.length) return 0;
    const spelled = letters.every((letter, i) => {
      const unit = this.units[column - letters.length + i]!;
      return unit.kind === "word" && unit.key === letter;
    });
    return spelled ? letters.length : 0;
  }

  // Scoring

  private relax(rowIndex: number, cols: number, score: Float64Array, back: Uint8Array, jumpSource: Int32Array): void {
    const row = rowIndex * cols;
    let bestColumn = -1;
    let bestValue = -Infinity;
    for (let column = 0; column < cols; column++) {
      if (score[row + column]! > bestValue) {
        bestValue = score[row + column]!;
        bestColumn = column;
      }
    }
    if (bestColumn < 0) return;
    for (let column = 0; column < cols; column++) {
      if (column === bestColumn) continue;
      const value = bestValue - Scoring.jump(bestColumn, column);
      if (value > score[row + column]!) {
        score[row + column] = value;
        back[row + column] = Step.jump;
        jumpSource[row + column] = bestColumn;
      }
    }
    for (let column = 0; column < cols - 1; column++) {
      if (score[row + column]! <= -Infinity) continue;
      const value = score[row + column]! - this.deletionCost[column]!;
      if (value > score[row + column + 1]!) {
        score[row + column + 1] = value;
        back[row + column + 1] = Step.delete;
      }
    }
  }

  private insertionCost(heard: HeardUnit, previous: HeardUnit | undefined): number {
    if (heard.isFiller) return Scoring.insertFiller;
    if (previous?.unit.key === heard.unit.key) return Scoring.insertRepeat;
    return Scoring.insert;
  }

  private similarities(unit: MatchUnit): ReadonlyMap<number, number> {
    const key = Aligner.cacheKey(unit);
    const cached = this.similarityCache.get(key);
    if (cached !== undefined) return cached;
    const result = new Map<number, number>();
    for (const [index, candidate] of this.distinctUnits.entries()) {
      const sim = MatchUnit.similarity(candidate, unit);
      if (sim > 0) result.set(index, sim);
    }
    this.similarityCache.set(key, result);
    return result;
  }

  private static cacheKey(unit: MatchUnit): string {
    return `${unit.kind}|${unit.key}|${unit.sound}` + unit.alternatives.map((alternative) => `|${alternative.key}`).join("");
  }
}

const Step = { none: 0, start: 1, diagonal: 2, insert: 3, delete: 4, jump: 5, spell: 6 } as const;

export const Scoring = {
  matchThreshold: 0.75,
  exact: 2.0,
  substitute: -0.8,
  /** A mismatch on a word the recogniser was unsure of costs little: it's probably the recogniser, not the speaker. */
  substituteUnsure: -0.3,
  insert: -1.0,
  insertFiller: -0.15,
  /** Saying a word twice in a row ("I I want") is a stutter, not a jump back. */
  insertRepeat: 0.0,
  /** Costs of leaving a script unit unsaid. */
  deleteContent: 0.9,
  deleteFunction: 0.6,

  pair(similarity: number, mismatch: number): number {
    if (similarity >= 0.999) return Scoring.exact;
    if (similarity >= Scoring.matchThreshold) return 1.2 + 0.8 * (similarity - Scoring.matchThreshold) / (1 - Scoring.matchThreshold);
    return mismatch;
  },

  /** A jump must be paid for by at least two agreeing words after it (one match gains 3 over an insertion),
   * so a stray ad-lib word can't drag the position. Cost grows slowly with distance so long skips stay possible. */
  jump(from: number, to: number): number {
    const distance = to - from;
    if (distance === 0) return 0;
    if (distance > 0) return 3.2 + 0.6 * Math.log2(distance + 1);
    return 3.4 + 0.6 * Math.log2(-distance + 1);
  },
};
