import type { ScriptDocument, ScriptRevision } from "../ScriptModel/index.ts";
import { TokenRemap } from "../ScriptModel/index.ts";
import {
  asArray, asBool, asInt, asNumber, asObject, asString, decodeRawValue, DecodingError, join,
  optionalField, requiredField, type JSONObject, type JSONValue,
} from "../Support/JSONCoding.ts";

// Shared contract: persisted by Storage, produced and consumed by Memorise, RehearsalAnalysis and Rehearsal.

const visibilities = ["shown", "initial", "hidden"] as const;
export type Visibility =
  | "shown"
  /** Only the first letter (or first character) is shown; the rest is an underline the word's width. */
  | "initial"
  /** A blank underline the word's width. */
  | "hidden";

export const Visibility = {
  allCases: visibilities,
  encode(value: Visibility): string { return value; },
  decode(value: JSONValue, path = ""): Visibility { return decodeRawValue(value, visibilities, path); },
};

const fadeStyles = ["firstLettersThenBlank", "wordsVanish", "keyWordsLast", "wholeLines"] as const;
export type FadeStyle =
  /** Word by word: shown → first letter → blank. */
  | "firstLettersThenBlank"
  /** Word by word: shown → blank, no first-letter step. */
  | "wordsVanish"
  /** Like firstLettersThenBlank, but function words fade first and content words need one extra clean round. */
  | "keyWordsLast"
  /** A whole sentence (or poem line) fades together, only once every word in it is mastered. */
  | "wholeLines";

export const FadeStyle = {
  allCases: fadeStyles,
  encode(value: FadeStyle): string { return value; },
  decode(value: JSONValue, path = ""): FadeStyle { return decodeRawValue(value, fadeStyles, path); },
};

const missPolicies = ["showAgain", "stepBack"] as const;
export type MissPolicy =
  /** A missed word comes back fully. */
  | "showAgain"
  /** A missed word moves back one step (blank → first letter → shown). */
  | "stepBack";

export const MissPolicy = {
  allCases: missPolicies,
  encode(value: MissPolicy): string { return value; },
  decode(value: JSONValue, path = ""): MissPolicy { return decodeRawValue(value, missPolicies, path); },
};

export interface FadeSettings {
  style: FadeStyle;
  /** Clean rounds in a row before a word shrinks to its first letter. */
  cleanRoundsToInitial: number;
  /** Clean rounds in a row before a word disappears. */
  cleanRoundsToHidden: number;
  onMiss: MissPolicy;
  /** Keep the first word of each sentence visible until the rest of the sentence is hidden. */
  keepSentenceStarts: boolean;
}

function makeFadeSettings({
  style = "firstLettersThenBlank", cleanRoundsToInitial = 1, cleanRoundsToHidden = 2,
  onMiss = "showAgain", keepSentenceStarts = false,
}: Partial<FadeSettings> = {}): FadeSettings {
  return { style, cleanRoundsToInitial, cleanRoundsToHidden, onMiss, keepSentenceStarts };
}

export const FadeSettings = {
  make: makeFadeSettings,
  default: Object.freeze(makeFadeSettings()),
  encode(value: FadeSettings): JSONObject {
    return {
      style: FadeStyle.encode(value.style), cleanRoundsToInitial: value.cleanRoundsToInitial,
      cleanRoundsToHidden: value.cleanRoundsToHidden, onMiss: MissPolicy.encode(value.onMiss),
      keepSentenceStarts: value.keepSentenceStarts,
    };
  },
  decode(value: JSONValue, path = ""): FadeSettings {
    const object = asObject(value, path);
    return {
      style: requiredField(object, "style", FadeStyle.decode, path),
      cleanRoundsToInitial: requiredField(object, "cleanRoundsToInitial", asInt, path),
      cleanRoundsToHidden: requiredField(object, "cleanRoundsToHidden", asInt, path),
      onMiss: requiredField(object, "onMiss", MissPolicy.decode, path),
      keepSentenceStarts: requiredField(object, "keepSentenceStarts", asBool, path),
    };
  },
};

const tokenOutcomes = ["clean", "hintedInitial", "hintedFull", "missed", "unclear", "notReached"] as const;
/** How one token went in one take, for mastery. */
export type TokenOutcome =
  /** Said correctly with no hint. */
  | "clean"
  | "hintedInitial"
  | "hintedFull"
  /** Skipped or said wrong. */
  | "missed"
  /** The recogniser was unsure; leaves mastery unchanged. */
  | "unclear"
  /** The take ended before this token. */
  | "notReached";

export const TokenOutcome = {
  allCases: tokenOutcomes,
  encode(value: TokenOutcome): string { return value; },
  decode(value: JSONValue, path = ""): TokenOutcome { return decodeRawValue(value, tokenOutcomes, path); },
};

export interface TokenMastery {
  cleanStreak: number;
  cleanTotal: number;
  missTotal: number;
  hintTotal: number;
  lastOutcome?: TokenOutcome | undefined;
}

export const TokenMastery = {
  make({ cleanStreak = 0, cleanTotal = 0, missTotal = 0, hintTotal = 0, lastOutcome }: Partial<TokenMastery> = {}): TokenMastery {
    return { cleanStreak, cleanTotal, missTotal, hintTotal, lastOutcome };
  },
  encode(value: TokenMastery): JSONObject {
    const { cleanStreak, cleanTotal, missTotal, hintTotal, lastOutcome } = value;
    const object: JSONObject = { cleanStreak, cleanTotal, missTotal, hintTotal };
    if (lastOutcome !== undefined) object.lastOutcome = TokenOutcome.encode(lastOutcome);
    return object;
  },
  decode(value: JSONValue, path = ""): TokenMastery {
    const object = asObject(value, path);
    return {
      cleanStreak: requiredField(object, "cleanStreak", asInt, path),
      cleanTotal: requiredField(object, "cleanTotal", asInt, path),
      missTotal: requiredField(object, "missTotal", asInt, path),
      hintTotal: requiredField(object, "hintTotal", asInt, path),
      lastOutcome: optionalField(object, "lastOutcome", TokenOutcome.decode, path),
    };
  },
};

/** Mastery for every token of one script revision. */
export interface MasterySnapshot {
  revision: ScriptRevision;
  tokens: TokenMastery[];
  /** Full-run or timed takes that updated this snapshot. */
  rounds: number;
}

export const MasterySnapshot = {
  make({ revision, tokens, rounds = 0 }: Omit<MasterySnapshot, "rounds"> & { rounds?: number }): MasterySnapshot {
    return { revision, tokens: tokens.map((token) => ({ ...token })), rounds };
  },
  fresh(document: ScriptDocument): MasterySnapshot {
    return { revision: document.revision, tokens: document.tokens.map(() => TokenMastery.make()), rounds: 0 };
  },
  /** Carries mastery across a script edit: tokens that survive keep their history, new tokens start fresh. */
  migrated(mastery: MasterySnapshot, old: ScriptDocument, next: ScriptDocument): MasterySnapshot {
    if (old.revision !== mastery.revision) return MasterySnapshot.fresh(next);
    const migrated = next.tokens.map(() => TokenMastery.make());
    for (const [oldIndex, newIndex] of TokenRemap.mapDocuments(old, next).entries()) {
      if (newIndex !== undefined && oldIndex < mastery.tokens.length) migrated[newIndex] = { ...mastery.tokens[oldIndex]! };
    }
    return { revision: next.revision, tokens: migrated, rounds: mastery.rounds };
  },
  encode(value: MasterySnapshot): JSONObject {
    return { revision: value.revision, tokens: value.tokens.map(TokenMastery.encode), rounds: value.rounds };
  },
  decode(value: JSONValue, path = ""): MasterySnapshot {
    const object = asObject(value, path);
    return {
      revision: requiredField(object, "revision", asString, path),
      tokens: requiredField(object, "tokens", (items, p) => asArray(items, p).map((item, index) => TokenMastery.decode(item, join(p, index))), path),
      rounds: requiredField(object, "rounds", asInt, path),
    };
  },
};

export type HintLevel = 1 | 2;

export const HintLevel = {
  initial: 1,
  full: 2,
  encode(value: HintLevel): number { return value; },
  decode(value: JSONValue, path = ""): HintLevel {
    const raw = asInt(value, path);
    if (raw !== 1 && raw !== 2) throw new DecodingError(path, `unknown HintLevel case ${raw}`);
    return raw;
  },
} as const;

export interface HintRecord {
  tokenIndex: number;
  level: HintLevel;
  /** Take-timeline time the hint appeared. */
  at: number;
  /** True when the speaker asked for it; false when the pause triggered it. */
  manual: boolean;
}

export const HintRecord = {
  make({ tokenIndex, level, at, manual }: HintRecord): HintRecord { return { tokenIndex, level, at, manual }; },
  encode({ tokenIndex, level, at, manual }: HintRecord): JSONObject {
    return { tokenIndex, level: HintLevel.encode(level), at, manual };
  },
  decode(value: JSONValue, path = ""): HintRecord {
    const object = asObject(value, path);
    return {
      tokenIndex: requiredField(object, "tokenIndex", asInt, path),
      level: requiredField(object, "level", HintLevel.decode, path),
      at: requiredField(object, "at", asNumber, path),
      manual: requiredField(object, "manual", asBool, path),
    };
  },
};

export interface HintSettings {
  enabled: boolean;
  /** Seconds without progress before the first letter appears. */
  initialDelay: number;
  /** Further seconds before the whole word appears. */
  fullDelay: number;
  /** Pauses at the end of a sentence get this much longer before a hint (a deliberate pause is not being stuck). */
  sentenceEndMultiplier: number;
}

function makeHintSettings({ enabled = true, initialDelay = 3, fullDelay = 3, sentenceEndMultiplier = 1.5 }: Partial<HintSettings> = {}): HintSettings {
  return { enabled, initialDelay, fullDelay, sentenceEndMultiplier };
}

export const HintSettings = {
  make: makeHintSettings,
  default: Object.freeze(makeHintSettings()),
  encode({ enabled, initialDelay, fullDelay, sentenceEndMultiplier }: HintSettings): JSONObject {
    return { enabled, initialDelay, fullDelay, sentenceEndMultiplier };
  },
  decode(value: JSONValue, path = ""): HintSettings {
    const object = asObject(value, path);
    return {
      enabled: requiredField(object, "enabled", asBool, path),
      initialDelay: requiredField(object, "initialDelay", asNumber, path),
      fullDelay: requiredField(object, "fullDelay", asNumber, path),
      sentenceEndMultiplier: requiredField(object, "sentenceEndMultiplier", asNumber, path),
    };
  },
};
