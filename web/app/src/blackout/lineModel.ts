// Turns each RehearsalSession change into what the Blackout line must do: words to pop in, words that go red, words
// that heal, words a restart takes back, and the hint ghost. No DOM and no timers, so it can be tested in Node.
import { HintLevel } from "../../../src/Memorise/index.ts";
import { LiveToken, type RehearsalResult } from "../../../src/Rehearsal/index.ts";

export type WordKind = "said" | "close" | "unsure" | "held" | "miss" | "skip";

export interface LineWord {
  readonly index: number;
  kind: WordKind;
  /** For a held word: what it becomes if the miss is still there when the hold ends. */
  target: WordKind;
  /** The update that started the hold. */
  heldAt: number;
  /** What the speaker said instead, for a substituted word. */
  heard: string | undefined;
}

export interface HintCue {
  readonly index: number;
  /** The whole word; otherwise its first letter and a line for the rest. */
  readonly full: boolean;
}

export interface LineUpdate {
  /** Newly confirmed words, in script order: they pop in. */
  readonly fresh: LineWord[];
  /** Words the session took back (the speaker restarted before them): they leave the line. */
  readonly retracted: LineWord[];
  /** Words already on the line whose look changed. */
  readonly restyled: LineWord[];
  /** Words that were red or held and are now right: they settle with a small pop. */
  readonly healed: LineWord[];
  /** Possible misses landed grey; each turns red when its hold ends unless a later update settles it. */
  readonly held: LineWord[];
  /** Held words a later word has passed while still wrong: they go red now, with the shake. */
  readonly flipped: LineWord[];
  readonly liveCursor: number;
  readonly hint: HintCue | undefined;
}

export interface SessionView {
  readonly tokens: readonly LiveToken[];
  readonly liveCursor: number;
}

export const isRed = (kind: WordKind): boolean => kind === "miss" || kind === "skip";

export function kindOf(status: LiveToken["status"]): WordKind | undefined {
  switch (status.kind) {
    case "pending": return undefined;
    case "correct": return "said";
    case "approximate": return "close";
    case "unclear": return "unsure";
    case "substituted": return "miss";
    case "skipped": return "skip";
  }
}

export class LineModel {
  /** Words on the line, in script order. */
  readonly words: LineWord[] = [];
  readonly #byIndex = new Map<number, LineWord>();
  #update = 0;

  word(index: number): LineWord | undefined {
    return this.#byIndex.get(index);
  }

  /** Every word still held turns red now: the take is ending and no later word will settle them. */
  expireAllHolds(): LineWord[] {
    return this.words.filter((word) => this.expireHold(word));
  }

  update({ tokens, liveCursor }: SessionView): LineUpdate {
    const update = ++this.#update;
    const fresh: LineWord[] = [], retracted: LineWord[] = [], restyled: LineWord[] = [];
    const healed: LineWord[] = [], held: LineWord[] = [], flipped: LineWord[] = [];
    const hold = (word: LineWord, target: WordKind) => {
      word.kind = "held";
      word.target = target;
      word.heldAt = update;
      held.push(word);
    };
    for (const token of tokens) {
      const kind = kindOf(token.status);
      const word = this.#byIndex.get(token.index);
      if (!kind) { if (word) retracted.push(word); continue; }
      const heard = token.status.kind === "substituted" ? token.status.heard : undefined;
      if (!word) {
        const made: LineWord = { index: token.index, kind, target: kind, heldAt: 0, heard };
        if (isRed(kind)) hold(made, kind);
        this.#byIndex.set(token.index, made);
        fresh.push(made);
      } else if (isRed(kind)) {
        const heardChanged = word.heard !== heard;
        word.heard = heard;
        if (word.kind === "held") word.target = kind;
        else if (isRed(word.kind)) { if (word.kind !== kind || heardChanged) { word.kind = kind; restyled.push(word); } }
        else { hold(word, kind); restyled.push(word); }
      } else if (word.kind !== kind) {
        if (isRed(word.kind) || word.kind === "held") healed.push(word);
        word.kind = kind;
        word.heard = undefined;
        restyled.push(word);
      }
    }
    for (const word of retracted) {
      this.#byIndex.delete(word.index);
      this.words.splice(this.words.indexOf(word), 1);
    }
    // A miss turns red once a later word lands and it is still a miss.
    const newest = fresh.reduce((n, w) => Math.max(n, w.index), -1);
    for (const word of this.words) {
      if (word.kind === "held" && word.heldAt < update && word.index < newest) {
        word.kind = word.target;
        flipped.push(word);
      }
    }
    for (const word of fresh) {
      let at = this.words.length;
      while (at > 0 && this.words[at - 1]!.index > word.index) at--;
      this.words.splice(at, 0, word);
    }
    return { fresh, retracted, restyled, healed, held, flipped, liveCursor, hint: hintCue(tokens, liveCursor, this.#byIndex) };
  }

  /** The hold timer for `word` ran out; `heldAt` is the update that started that timer's hold, so a stale timer from
   *  an earlier hold of the same word can't cut a newer one short. Returns true when the word goes red now. */
  expireHold(word: LineWord, heldAt = word.heldAt): boolean {
    if (this.#byIndex.get(word.index) !== word || word.kind !== "held" || word.heldAt !== heldAt) return false;
    word.kind = word.target;
    return true;
  }
}

/** The next word as a ghost after the caret, once the session has given a hint for it and it isn't said yet. */
function hintCue(tokens: readonly LiveToken[], liveCursor: number, onLine: ReadonlyMap<number, LineWord>): HintCue | undefined {
  const token = tokens[liveCursor];
  if (!token || token.status.kind !== "pending" || token.hint === undefined || onLine.has(liveCursor)) return undefined;
  return { index: liveCursor, full: LiveToken.display(token) === "shown" };
}

// After the take

export interface SheetMark {
  readonly index: number;
  readonly kind: "miss" | "skip";
  /** What the speaker said instead, for a miss. */
  readonly heard: string | undefined;
}

export interface BlackoutOutcome {
  readonly result: RehearsalResult;
  /** The words to mark on the sheet, in script order. */
  readonly marks: readonly SheetMark[];
  /** Words that started hidden and were said right without the whole word as a hint: the report's "from memory". */
  readonly fromMemory: number;
  readonly wordCount: number;
}

export function outcomeOf(tokens: readonly LiveToken[], result: RehearsalResult): BlackoutOutcome {
  const marks: SheetMark[] = [];
  let fromMemory = 0;
  for (const token of tokens) {
    const status = token.status;
    if (status.kind === "substituted") marks.push({ index: token.index, kind: "miss", heard: status.heard });
    else if (status.kind === "skipped") marks.push({ index: token.index, kind: "skip", heard: undefined });
    else if ((status.kind === "correct" || status.kind === "approximate") && token.visibility !== "shown" && token.hint !== HintLevel.full) fromMemory++;
  }
  return { result, marks, fromMemory, wordCount: tokens.length };
}

/** Every word has a verdict and the speaker is past the last one: the speech is over. */
export function reachedEnd({ tokens, liveCursor }: SessionView): boolean {
  return tokens.length > 0 && liveCursor >= tokens.length && tokens.every((token) => token.status.kind !== "pending");
}
