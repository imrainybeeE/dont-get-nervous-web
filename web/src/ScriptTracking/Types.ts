// Shared contract: SpeechIO produces these, trackers and sessions consume them. Changes go through the owner of this
// file.
import {
  asBool,
  asInt,
  asNumber,
  asObject,
  asString,
  decodeCase,
  decodeRange,
  DecodingError,
  encodeCase,
  encodeRange,
  type JSONObject,
  type JSONValue,
  optionalField,
  requiredField,
} from "../Support/JSONCoding.ts";
import type { AsyncStream } from "../Support/AsyncStream.ts";
import type { Range } from "../Support/Range.ts";
import { canonical, fold, isPunctuationScalar, trimming } from "../Support/Text.ts";
import type { ScriptLanguage } from "../ScriptModel/index.ts";

/** A recognised word. Times are seconds on the take timeline (0 = when the take started). */
export interface HeardWord {
  text: string;
  start?: number | undefined;
  end?: number | undefined;
  /** From 0 to 1, from the recogniser; undefined for live (interim) words. */
  confidence?: number | undefined;
}

export const HeardWord = {
  make(text: string, start?: number, end?: number, confidence?: number): HeardWord {
    return { text, start, end, confidence };
  },
  encode(word: HeardWord): JSONObject {
    const object: JSONObject = { text: word.text };
    if (word.start !== undefined) object.start = word.start;
    if (word.end !== undefined) object.end = word.end;
    if (word.confidence !== undefined) object.confidence = word.confidence;
    return object;
  },
  decode(value: JSONValue, path = ""): HeardWord {
    const object = asObject(value, path);
    return {
      text: requiredField(object, "text", asString, path),
      start: optionalField(object, "start", asNumber, path),
      end: optionalField(object, "end", asNumber, path),
      confidence: optionalField(object, "confidence", asNumber, path),
    };
  },
};

export type TranscriptEvent =
  /** Live guess for speech after the last final result. Replaces the previous volatile words entirely. */
  | { kind: "volatile"; words: HeardWord[]; at: number }
  /** Confirmed words, in order. Clears the volatile words they cover. */
  | { kind: "final"; words: HeardWord[]; at: number }
  /** Microphone level from 0 to 1 for the UI meter. */
  | { kind: "audioLevel"; level: number; at: number }
  | { kind: "ended"; at: number };

export const TranscriptEvent = {
  time(event: TranscriptEvent): number {
    return event.at;
  },
};

/** Where a take's compressed audio goes. Rehearsal hands one to the
 *  speech source, which writes the recording once the take stops. */
export interface RecordingTarget {
  write(audio: Blob): Promise<void>;
}

export interface RecognitionRequest {
  language: ScriptLanguage;
  localeIdentifier: string;
  /** Unusual words from the script (names, jargon) that the recogniser should expect. */
  contextualStrings: string[];
  /** Where to write the compressed take audio; undefined means no recording. */
  recording?: RecordingTarget | undefined;
}

/** Anything that turns speech into transcript events: the live microphone, an audio file, or a test script. */
export interface SpeechSource {
  start(request: RecognitionRequest): Promise<AsyncStream<TranscriptEvent>>;
  stop(): Promise<void>;
}

export type TokenStatus =
  | { readonly kind: "pending" }
  | { readonly kind: "correct" }
  /** Close but not exact (a likely mishearing or slight slip). Counts as said. */
  | { readonly kind: "approximate" }
  /** The speaker said a different word here. */
  | { readonly kind: "substituted"; readonly heard: string }
  /** The recogniser was unsure; not held against the speaker. */
  | { readonly kind: "unclear" }
  | { readonly kind: "skipped" };

const simpleStatuses = ["pending", "correct", "approximate", "unclear", "skipped"] as const;

export const TokenStatus = {
  pending: Object.freeze({ kind: "pending" }) as TokenStatus,
  correct: Object.freeze({ kind: "correct" }) as TokenStatus,
  approximate: Object.freeze({ kind: "approximate" }) as TokenStatus,
  unclear: Object.freeze({ kind: "unclear" }) as TokenStatus,
  skipped: Object.freeze({ kind: "skipped" }) as TokenStatus,
  substituted(heard: string): TokenStatus {
    return { kind: "substituted", heard };
  },
  isSaid(status: TokenStatus): boolean {
    return status.kind === "correct" || status.kind === "approximate" || status.kind === "unclear";
  },
  isError(status: TokenStatus): boolean {
    return status.kind === "substituted" || status.kind === "skipped";
  },
  /** Value equality: the heard words compare canonically (equivalent spellings equal). */
  equals(a: TokenStatus, b: TokenStatus): boolean {
    return a.kind === b.kind && (a.kind !== "substituted" || canonical(a.heard) === canonical((b as { heard: string }).heard));
  },
  encode(status: TokenStatus): JSONObject {
    return status.kind === "substituted" ? encodeCase("substituted", { heard: status.heard }) : encodeCase(status.kind);
  },
  decode(value: JSONValue, path = ""): TokenStatus {
    const [name, values, casePath] = decodeCase(value, path, ["pending", "correct", "approximate", "substituted", "unclear", "skipped"]);
    if (name === "substituted") return TokenStatus.substituted(requiredField(values, "heard", asString, casePath));
    const simple = simpleStatuses.find((s) => s === name);
    if (simple === undefined) throw new DecodingError(path, `unknown TokenStatus case "${name}"`);
    return TokenStatus[simple];
  },
};

/** A heard word that matched nothing in the script: fillers, ad-libs, repeated words. */
export interface ExtraWord {
  word: HeardWord;
  /** The script token it came after; undefined if before the first token. */
  afterToken?: number | undefined;
  isFiller: boolean;
}

export const ExtraWord = {
  encode(extra: ExtraWord): JSONObject {
    const object: JSONObject = { word: HeardWord.encode(extra.word), isFiller: extra.isFiller };
    if (extra.afterToken !== undefined) object.afterToken = extra.afterToken;
    return object;
  },
  decode(value: JSONValue, path = ""): ExtraWord {
    const object = asObject(value, path);
    return {
      word: requiredField(object, "word", HeardWord.decode, path),
      afterToken: optionalField(object, "afterToken", asInt, path),
      isFiller: requiredField(object, "isFiller", asBool, path),
    };
  },
};

export type TrackerEvent =
  /** The speaker went back and repeated from `toToken` after reaching `fromToken`. */
  | { kind: "restart"; fromToken: number; toToken: number; at: number }
  | { kind: "skip"; tokens: Range; at: number }
  | { kind: "reachedEnd"; at: number };

export const TrackerEvent = {
  encode(event: TrackerEvent): JSONObject {
    switch (event.kind) {
      case "restart":
        return encodeCase("restart", { fromToken: event.fromToken, toToken: event.toToken, at: event.at });
      case "skip":
        return encodeCase("skip", { tokens: encodeRange(event.tokens), at: event.at });
      case "reachedEnd":
        return encodeCase("reachedEnd", { at: event.at });
    }
  },
  decode(value: JSONValue, path = ""): TrackerEvent {
    const [name, values, p] = decodeCase(value, path, ["restart", "skip", "reachedEnd"]);
    switch (name) {
      case "restart":
        return {
          kind: "restart",
          fromToken: requiredField(values, "fromToken", asInt, p),
          toToken: requiredField(values, "toToken", asInt, p),
          at: requiredField(values, "at", asNumber, p),
        };
      case "skip":
        return { kind: "skip", tokens: requiredField(values, "tokens", decodeRange, p), at: requiredField(values, "at", asNumber, p) };
      case "reachedEnd":
        return { kind: "reachedEnd", at: requiredField(values, "at", asNumber, p) };
      default:
        throw new DecodingError(path, `unknown TrackerEvent case "${name}"`);
    }
  },
};

export interface TrackingSnapshot {
  /** Per-token status for display: committed results plus the live, unconfirmed guess. */
  statuses: TokenStatus[];
  /** Per-token status from confirmed speech only. Use this for grading. */
  committedStatuses: TokenStatus[];
  /** Next expected token, from confirmed speech. */
  cursor: number;
  /** Next expected token, including live speech. Drives the on-screen marker. */
  liveCursor: number;
  /** Next expected token after every confirmed word, including words still waiting for context before they're
   *  graded. Use it to tell that the speaker has reached a point; use `cursor` and `committedStatuses` for grades. */
  confirmedCursor: number;
  /** When the word that brought `confirmedCursor` to its position finished. */
  confirmedEnd?: number | undefined;
  /** Take-timeline time each token was said, if known. */
  tokenTimes: (number | undefined)[];
  /** When `liveCursor` last moved forward. Drives stuck detection. */
  lastProgressAt?: number | undefined;
  extraWords: ExtraWord[];
  events: TrackerEvent[];
}

export const TrackingSnapshot = {
  make(tokenCount: number): TrackingSnapshot {
    const statuses = new Array<TokenStatus>(tokenCount).fill(TokenStatus.pending);
    return {
      statuses,
      committedStatuses: [...statuses],
      cursor: 0,
      liveCursor: 0,
      confirmedCursor: 0,
      confirmedEnd: undefined,
      tokenTimes: new Array<number | undefined>(tokenCount).fill(undefined),
      lastProgressAt: undefined,
      extraWords: [],
      events: [],
    };
  },
  /** A deep copy. */
  copy(snapshot: TrackingSnapshot): TrackingSnapshot {
    return structuredClone(snapshot);
  },
};

/** Follows a speaker through a script. `copy()` takes a snapshot. */
export interface ScriptTracker {
  readonly snapshot: TrackingSnapshot;
  /** Feeds one transcript event; returns tracker events committed by it. */
  ingest(event: TranscriptEvent): TrackerEvent[];
  /** Moves the expected position when the user taps a word. Everything heard so far is graded where it was; statuses
   *  already recorded are kept. */
  reposition(toToken: number, at: number): void;
  /** Ends a drill pass where confirmed speech reached `confirmedCursor`: words up to there are graded where they were,
   *  and words heard after them start the next pass at `index`. */
  restartPass(atToken: number, at: number): void;
  copy(): ScriptTracker;
}

/** Hesitation sounds and filler phrases. Extra words that are fillers cost the speaker nothing in tracking but are
 *  counted in reports. */
export const FillerWords = {
  isFiller(word: string, language: ScriptLanguage): boolean {
    const folded = trimming(fold(word), isPunctuationScalar);
    return vocabulary(language).has(folded);
  },
  /** A fresh set each call. */
  words(language: ScriptLanguage): Set<string> {
    return new Set(vocabulary(language));
  },
};

function vocabulary(language: ScriptLanguage): ReadonlySet<string> {
  switch (language) {
    case "en":
      return english;
    case "ms":
      return malay;
    case "zh":
      return mandarin;
  }
}

const english = new Set(["um", "umm", "uh", "uhh", "er", "erm", "ah", "eh", "hmm", "mm", "like", "so", "basically", "actually", "lah"]);
const malay = new Set(["um", "uh", "er", "erm", "ah", "eh", "emm", "aa", "macam", "lah", "kan", "tu"]);
const mandarin = new Set(["嗯", "呃", "啊", "那个", "就是", "然后", "这个", "哦", "额"]);
