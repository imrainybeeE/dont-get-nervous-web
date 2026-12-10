import { HintRecord, TokenOutcome, Visibility } from "../Memorise/index.ts";
import { alignTake } from "./TakeAlignment.ts";
import type { ScriptDocument, ScriptRevision } from "../ScriptModel/index.ts";
import { ExtraWord, HeardWord, TokenStatus, TrackerEvent } from "../ScriptTracking/index.ts";
import {
  asArray, asBool, asInt, asNumber, asObject, asString, decodeCase, decodeDate, decodeRange, DecodingError, encodeCase, encodeDate, encodeRange, join, optionalField, requiredField, type JSONObject, type JSONValue, encodePreciseDate,
} from "../Support/JSONCoding.ts";
import type { Range } from "../Support/Range.ts";
import { canonical } from "../Support/Text.ts";
import { newUUID, parseUUID, type UUID } from "../Support/UUID.ts";

// Shared contract: Rehearsal produces TakeDetail, RehearsalAnalysis turns it into TakeReport, Storage persists both.

export type TakeMode =
  /** `blackout`: said in Blackout, every word hidden from the start. Older takes don't say, and count as ordinary runs. */
  | { kind: "fullRun"; blackout?: true }
  /** Repeat a token range until it is said cleanly `cleanPassesNeeded` times in a row. */
  | { kind: "drill"; tokens: Range; cleanPassesNeeded: number }
  /** A full run against a target duration in seconds, in Blackout when `blackout` says so. */
  | { kind: "timed"; target: number; blackout?: true };

export const TakeMode = {
  fullRun: Object.freeze({ kind: "fullRun" } as const),
  blackout: Object.freeze({ kind: "fullRun", blackout: true } as const),
  drill(tokens: Range, cleanPassesNeeded: number): TakeMode { return { kind: "drill", tokens: { ...tokens }, cleanPassesNeeded }; },
  timed(target: number, blackout = false): TakeMode { return blackout ? { kind: "timed", target, blackout: true } : { kind: "timed", target }; },
  /** Blackout is a full or timed run with every word hidden from the start. */
  withBlackout(mode: TakeMode): TakeMode {
    return mode.kind === "fullRun" ? TakeMode.blackout : mode.kind === "timed" ? TakeMode.timed(mode.target, true) : mode;
  },
  isBlackout(mode: TakeMode): boolean { return mode.kind !== "drill" && mode.blackout === true; },
  updatesMastery(mode: TakeMode): boolean {
    return mode.kind !== "drill";
  },
  encode(mode: TakeMode): JSONObject {
    switch (mode.kind) {
      case "fullRun": return encodeCase("fullRun", mode.blackout ? { blackout: true } : {});
      case "drill": return encodeCase("drill", { tokens: encodeRange(mode.tokens), cleanPassesNeeded: mode.cleanPassesNeeded });
      case "timed": return encodeCase("timed", mode.blackout ? { target: mode.target, blackout: true } : { target: mode.target });
    }
  },
  decode(value: JSONValue, path = ""): TakeMode {
    const [name, values, casePath] = decodeCase(knownCases(value, ["fullRun", "drill", "timed"], path), path);
    switch (name) {
      case "fullRun": return values.blackout === true ? TakeMode.blackout : TakeMode.fullRun;
      case "drill": return TakeMode.drill(
        requiredField(values, "tokens", halfOpenRange, casePath), requiredField(values, "cleanPassesNeeded", asInt, casePath),
      );
      case "timed": return TakeMode.timed(requiredField(values, "target", asNumber, casePath), values.blackout === true);
      default: throw new DecodingError(path, `unknown TakeMode case "${name}"`);
    }
  },
};

export interface DrillPass {
  start: number;
  end: number;
  clean: boolean;
}

export const DrillPass = {
  make({ start, end, clean }: DrillPass): DrillPass { return { start, end, clean }; },
  encode({ start, end, clean }: DrillPass): JSONObject { return { start, end, clean }; },
  decode(value: JSONValue, path = ""): DrillPass {
    const object = asObject(value, path);
    return {
      start: requiredField(object, "start", asNumber, path),
      end: requiredField(object, "end", asNumber, path),
      clean: requiredField(object, "clean", asBool, path),
    };
  },
};

/** Everything recorded about one rehearsal. Token arrays are indexed by `ScriptDocument.tokens` of `revision`. */
export interface TakeDetail {
  id: UUID;
  scriptID: UUID;
  revision: ScriptRevision;
  mode: TakeMode;
  startedAt: Date;
  /** Sub-millisecond precision that JS Date cannot round-trip; survives structuredClone but is not a JSON key. */
  startedAtReferenceSeconds?: number | undefined;
  duration: number;
  /** The recording device’s word boundaries; undefined for older takes. */
  tokenTexts?: string[] | undefined;
  statuses: TokenStatus[];
  /** What each token looked like when the take started. */
  visibility: Visibility[];
  outcomes: TokenOutcome[];
  tokenTimes: (number | undefined)[];
  /** Confirmed recognised words in order. */
  heardWords: HeardWord[];
  extraWords: ExtraWord[];
  events: TrackerEvent[];
  hints: HintRecord[];
  drillPasses: DrillPass[];
  /** File name of the compressed audio, relative to the take audio directory; undefined if not recorded. */
  audioFileName?: string | undefined;
}

export const TakeDetail = {
  aligned(take: TakeDetail, document: ScriptDocument): TakeDetail { return alignTake(take, document); },
  make({ id = newUUID(), drillPasses = [], ...fields }: Omit<TakeDetail, "id" | "drillPasses"> & {
    id?: UUID; drillPasses?: DrillPass[];
  }): TakeDetail {
    return structuredClone({ id, ...fields, drillPasses });
  },
  encode(value: TakeDetail): JSONObject {
    const object: JSONObject = {
      id: value.id, scriptID: value.scriptID, revision: value.revision, mode: TakeMode.encode(value.mode),
      startedAt: encodePreciseDate(value.startedAt, value.startedAtReferenceSeconds), duration: value.duration,
      statuses: value.statuses.map(TokenStatus.encode), visibility: value.visibility.map(Visibility.encode),
      outcomes: value.outcomes.map(TokenOutcome.encode), tokenTimes: value.tokenTimes.map((time) => time ?? null),
      heardWords: value.heardWords.map(HeardWord.encode), extraWords: value.extraWords.map(ExtraWord.encode),
      events: value.events.map(TrackerEvent.encode), hints: value.hints.map(HintRecord.encode),
      drillPasses: value.drillPasses.map(DrillPass.encode),
    };
    if (value.tokenTexts !== undefined) object.tokenTexts = value.tokenTexts;
    if (value.audioFileName !== undefined) object.audioFileName = value.audioFileName;
    return object;
  },
  decode(value: JSONValue, path = ""): TakeDetail {
    const object = asObject(value, path);
    const seconds = requiredField(object, "startedAt", asNumber, path);
    const startedAt = decodeDate(seconds, join(path, "startedAt"));
    return {
      id: requiredField(object, "id", decodeUUID, path),
      scriptID: requiredField(object, "scriptID", decodeUUID, path),
      revision: requiredField(object, "revision", asString, path),
      mode: requiredField(object, "mode", TakeMode.decode, path),
      startedAt,
      ...(encodeDate(startedAt) === seconds ? {} : { startedAtReferenceSeconds: seconds }),
      duration: requiredField(object, "duration", asNumber, path),
      tokenTexts: optionalField(object, "tokenTexts", decodeItems(asString), path),
      statuses: requiredField(object, "statuses", decodeItems(decodeStatus), path),
      visibility: requiredField(object, "visibility", decodeItems(Visibility.decode), path),
      outcomes: requiredField(object, "outcomes", decodeItems(TokenOutcome.decode), path),
      tokenTimes: requiredField(object, "tokenTimes", decodeItems((time, itemPath) => time === null ? undefined : asNumber(time, itemPath)), path),
      heardWords: requiredField(object, "heardWords", decodeItems(HeardWord.decode), path),
      extraWords: requiredField(object, "extraWords", decodeItems(ExtraWord.decode), path),
      events: requiredField(object, "events", decodeItems(decodeEvent), path),
      hints: requiredField(object, "hints", decodeItems(HintRecord.decode), path),
      drillPasses: requiredField(object, "drillPasses", decodeItems(DrillPass.decode), path),
      audioFileName: optionalField(object, "audioFileName", asString, path),
    };
  },
};

export interface ParagraphStats {
  paragraph: number;
  duration?: number | undefined;
  /** Words per minute (characters per minute for Mandarin). */
  pace?: number | undefined;
  errors: number;
  hints: number;
  restarts: number;
}

export const ParagraphStats = {
  make(value: ParagraphStats): ParagraphStats { return { ...value }; },
  encode({ paragraph, duration, pace, errors, hints, restarts }: ParagraphStats): JSONObject {
    const object: JSONObject = { paragraph, errors, hints, restarts };
    if (duration !== undefined) object.duration = duration;
    if (pace !== undefined) object.pace = pace;
    return object;
  },
  decode(value: JSONValue, path = ""): ParagraphStats {
    const object = asObject(value, path);
    return {
      paragraph: requiredField(object, "paragraph", asInt, path),
      duration: optionalField(object, "duration", asNumber, path),
      pace: optionalField(object, "pace", asNumber, path),
      errors: requiredField(object, "errors", asInt, path),
      hints: requiredField(object, "hints", asInt, path),
      restarts: requiredField(object, "restarts", asInt, path),
    };
  },
};

export interface TroubleSpot {
  sentence: number;
  /** Higher is worse. Weighted: missed words 3, full hints 2, first-letter hints 1, restarts 2. */
  score: number;
  missedWords: number;
  hints: number;
  restarts: number;
}

export const TroubleSpot = {
  make(value: TroubleSpot): TroubleSpot { return { ...value }; },
  encode({ sentence, score, missedWords, hints, restarts }: TroubleSpot): JSONObject { return { sentence, score, missedWords, hints, restarts }; },
  decode(value: JSONValue, path = ""): TroubleSpot {
    const object = asObject(value, path);
    return {
      sentence: requiredField(object, "sentence", asInt, path),
      score: requiredField(object, "score", asNumber, path),
      missedWords: requiredField(object, "missedWords", asInt, path),
      hints: requiredField(object, "hints", asInt, path),
      restarts: requiredField(object, "restarts", asInt, path),
    };
  },
};

export interface Pause {
  afterToken: number;
  seconds: number;
  atSentenceEnd: boolean;
}

export const Pause = {
  make(value: Pause): Pause { return { ...value }; },
  encode({ afterToken, seconds, atSentenceEnd }: Pause): JSONObject { return { afterToken, seconds, atSentenceEnd }; },
  decode(value: JSONValue, path = ""): Pause {
    const object = asObject(value, path);
    return {
      afterToken: requiredField(object, "afterToken", asInt, path),
      seconds: requiredField(object, "seconds", asNumber, path),
      atSentenceEnd: requiredField(object, "atSentenceEnd", asBool, path),
    };
  },
};

export interface TakeReport {
  /** Share of tokens said correctly while not fully visible and without a full hint, from 0 to 1.
   * Tokens the recogniser was unsure of are left out entirely. */
  fromMemory: number;
  /** Share of reached tokens said correctly, from 0 to 1. */
  accuracy: number;
  /** Share of the script reached, from 0 to 1. */
  reached: number;
  duration: number;
  /** Words per minute over the whole take (characters per minute for Mandarin). */
  pace?: number | undefined;
  /** Actual minus target duration for timed runs; positive means over time. */
  targetDelta?: number | undefined;
  paragraphs: ParagraphStats[];
  /** Worst first, at most 5. */
  troubleSpots: TroubleSpot[];
  restarts: number;
  skips: number;
  hintsUsed: number;
  fillers: Record<string, number>;
  /** Mid-sentence pauses of 1.5 s or more, and sentence-end pauses of 3 s or more. */
  longPauses: Pause[];
}

export const TakeReport = {
  make(value: TakeReport): TakeReport { return structuredClone(value); },
  encode(value: TakeReport): JSONObject {
    const object: JSONObject = {
      fromMemory: value.fromMemory, accuracy: value.accuracy, reached: value.reached, duration: value.duration,
      paragraphs: value.paragraphs.map(ParagraphStats.encode), troubleSpots: value.troubleSpots.map(TroubleSpot.encode),
      restarts: value.restarts, skips: value.skips, hintsUsed: value.hintsUsed, fillers: { ...value.fillers },
      longPauses: value.longPauses.map(Pause.encode),
    };
    if (value.pace !== undefined) object.pace = value.pace;
    if (value.targetDelta !== undefined) object.targetDelta = value.targetDelta;
    return object;
  },
  decode(value: JSONValue, path = ""): TakeReport {
    const object = asObject(value, path);
    return {
      fromMemory: requiredField(object, "fromMemory", asNumber, path),
      accuracy: requiredField(object, "accuracy", asNumber, path),
      reached: requiredField(object, "reached", asNumber, path),
      duration: requiredField(object, "duration", asNumber, path),
      pace: optionalField(object, "pace", asNumber, path),
      targetDelta: optionalField(object, "targetDelta", asNumber, path),
      paragraphs: requiredField(object, "paragraphs", decodeItems(ParagraphStats.decode), path),
      troubleSpots: requiredField(object, "troubleSpots", decodeItems(TroubleSpot.decode), path),
      restarts: requiredField(object, "restarts", asInt, path),
      skips: requiredField(object, "skips", asInt, path),
      hintsUsed: requiredField(object, "hintsUsed", asInt, path),
      fillers: requiredField(object, "fillers", decodeFillers, path),
      longPauses: requiredField(object, "longPauses", decodeItems(Pause.decode), path),
    };
  },
};

export function decodeUUID(value: JSONValue, path: string): UUID {
  const uuid = parseUUID(asString(value, path));
  if (uuid === undefined) throw new DecodingError(path, "expected a UUID");
  return uuid;
}

export function decodeItems<T>(decode: (value: JSONValue, path: string) => T) {
  return (value: JSONValue, path: string): T[] => asArray(value, path).map((item, index) => decode(item, join(path, index)));
}


function decodeFillers(value: JSONValue, path: string): Record<string, number> {
  const seen = new Set<string>();
  const entries: [string, number][] = [];
  for (const [key, count] of Object.entries(asObject(value, path))) {
    const identity = canonical(key);
    // The decoder keeps the first equivalent key and skips subsequent values.
    if (seen.has(identity)) continue;
    seen.add(identity);
    entries.push([key, asInt(count, join(path, key))]);
  }
  return Object.fromEntries(entries);
}

/** The enum decoder only counts case keys it recognises. */
function knownCases(value: JSONValue, cases: readonly string[], path: string): JSONObject {
  return Object.fromEntries(Object.entries(asObject(value, path)).filter(([key]) => cases.includes(key)));
}

/** A range decodes the first two elements of its array, ignoring a trailing suffix. */
function halfOpenRange(value: JSONValue, path: string): Range {
  return decodeRange(asArray(value, path).slice(0, 2), path);
}

function decodeStatus(value: JSONValue, path: string): TokenStatus {
  return TokenStatus.decode(knownCases(value, ["pending", "correct", "approximate", "substituted", "unclear", "skipped"], path), path);
}

function decodeEvent(value: JSONValue, path: string): TrackerEvent {
  const cases = knownCases(value, ["restart", "skip", "reachedEnd"], path);
  const [name, values, casePath] = decodeCase(cases, path);
  if (name === "skip") return {
    kind: "skip", tokens: requiredField(values, "tokens", halfOpenRange, casePath), at: requiredField(values, "at", asNumber, casePath),
  };
  return TrackerEvent.decode(cases, path);
}
