import type { Range } from "../Support/Range.ts";
import { canonical, fold, graphemes, isASCII, isNumber, isPunctuationScalar, isWhitespaceScalar, trimming, digitValue } from "../Support/Text.ts";
import type * as HanTable from "./HanTable.generated.ts";
import { NumberWords } from "./NumberWords.ts";
import type { ScriptLanguage } from "./Script.ts";
import { CharClass } from "./WordTokenizer.ts";

export type MatchUnitKind = "word" | "number" | "symbol" | "han";

/** The unit the tracker compares. Script text and recognised speech go through the same `Unitizer`, so
 *  "don't"/"do not", "42%"/"forty two percent" and traditional/simplified characters line up. */
export interface MatchUnit {
  /** Exact comparison form: folded word, "#2026", "<pct>", or a simplified Han character. */
  key: string;
  /** Loose comparison form: a consonant skeleton for Latin words, toneless pinyin for Han characters. */
  sound: string;
  kind: MatchUnitKind;
  /** Indices of the source words (script tokens or heard words) this unit came from. */
  sourceRange: Range;
  /** Other words that count as this one: "afternoon" for the "morning" of "morning/afternoon". */
  alternatives: MatchUnit[];
}

/** Words kept as words because they're usually not numbers ("no one", "a second chance"), but which still equal the
 *  written number when that's what the script has. */
const ambiguousNumberWords = new Map([
  ["one", "#1"],
  ["second", "#ord2"],
]);

export const MatchUnit = {
  make(key: string, sound: string, kind: MatchUnitKind, sourceRange: Range, alternatives: MatchUnit[] = []): MatchUnit {
    return { key: kind === "han" ? canonical(key) : key, sound, kind, sourceRange, alternatives };
  },

  /** 1 for the same unit, high values for likely mishearings, 0 for unrelated units. */
  similarity(unit: MatchUnit, other: MatchUnit): number {
    const direct = ownSimilarity(unit, other);
    if (!(direct < 1) || (unit.alternatives.length === 0 && other.alternatives.length === 0)) return direct;
    const viaAlternatives = [
      ...unit.alternatives.map((alternative) => MatchUnit.similarity(alternative, other)),
      ...other.alternatives.map((alternative) => MatchUnit.similarity(unit, alternative)),
    ];
    return Math.max(direct, viaAlternatives.length > 0 ? Math.max(...viaAlternatives) : 0);
  },
};

function ownSimilarity(unit: MatchUnit, other: MatchUnit): number {
  if (unit.key === other.key) return 1;
  if (unit.kind === "han" && other.kind === "han") {
    if (unit.sound === other.sound) return 0.9;
    if (HanReading.looseSound(unit.sound) === HanReading.looseSound(other.sound)) return 0.8;
    return 0;
  }
  if (unit.kind === "word" && other.kind === "word") {
    if (spokenForm(unit.key) === spokenForm(other.key)) return 1;
    if (unit.sound !== "" && unit.sound === other.sound) return 0.85;
    const ratio = EditDistance.similarity(unit.key, other.key);
    return ratio >= 0.75 ? ratio * 0.9 : 0;
  }
  if (unit.kind === "number" && other.kind === "word") return ambiguousNumberWords.get(other.key) === unit.key ? 1 : 0;
  if (unit.kind === "word" && other.kind === "number") return ambiguousNumberWords.get(unit.key) === other.key ? 1 : 0;
  return 0;
}

/** Titles are written short and said in full, in English or Malay. */
const titles = new Map([
  ["mr", "mister"], ["mrs", "missus"], ["dr", "doctor"], ["doktor", "doctor"], ["prof", "professor"], ["profesor", "professor"],
]);
/** A word as it is said: "dr" is "doctor". Units keep the written form
 *  (fixtures/script-model.json); only comparison reads them this way. */
const spokenForm = (key: string): string => titles.get(key) ?? key;

// Unitizer

type PieceKind = "word" | "number" | "symbol" | "han" | "zhNumeral";

interface Piece {
  text: string;
  kind: PieceKind;
  source: Range;
  alternatives: MatchUnit[];
}

const piece = (text: string, kind: PieceKind, source: Range, alternatives: MatchUnit[] = []): Piece => ({ text, kind, source, alternatives });

function unitOf(p: Piece): MatchUnit {
  switch (p.kind) {
    case "word":
      return MatchUnit.make(p.text, SoundKey.latin(p.text), "word", p.source, p.alternatives);
    case "number":
      return MatchUnit.make("#" + p.text, "#" + p.text, "number", p.source);
    case "symbol":
      return MatchUnit.make(p.text, p.text, "symbol", p.source);
    case "han":
    case "zhNumeral":
      return MatchUnit.make(p.text, HanReading.pinyin(p.text), "han", p.source);
  }
}

/** Punctuation around a word ("judges.", "“Hello", "学生，") is not part of it; % and ° are. */
const isSurroundingPunctuation = (scalar: string): boolean =>
  (isPunctuationScalar(scalar) || isWhitespaceScalar(scalar)) && scalar !== "%" && scalar !== "\u{00B0}";
const percentSymbol = "<pct>";
const symbolWords = new Map([
  ["percent", "<pct>"],
  ["peratus", "<pct>"],
  ["dollar", "<usd>"],
  ["dollars", "<usd>"],
  ["ringgit", "<myr>"],
]);
const currencyPrefixes = new Map([
  ["$", "<usd>"],
  ["\u{00A3}", "<gbp>"],
  ["\u{20AC}", "<eur>"],
]);

export const Unitizer = {
  /** Converts a list of words (as produced by `WordTokenizer`, or recognised words) into match units. Numbers may
   *  merge several words into one unit; contractions and Han characters split one word into several. */
  units(words: readonly string[], language: ScriptLanguage): MatchUnit[] {
    let pieces: Piece[] = [];
    words.forEach((word, index) => appendPieces(word, index, language, pieces));
    pieces = canonicaliseNumbers(pieces, language);
    return pieces.map(unitOf);
  },
};

function appendPieces(word: string, source: number, language: ScriptLanguage, pieces: Piece[]): void {
  const range: Range = { lowerBound: source, upperBound: source + 1 };
  let latin = "";
  const flushLatin = (): void => {
    if (latin !== "") {
      appendLatinPieces(latin, range, language, pieces);
      latin = "";
    }
  };
  for (const ch of graphemes(word)) {
    if (CharClass.isHan(ch)) {
      flushLatin();
      const simplified = HanReading.simplified(ch);
      pieces.push(piece(simplified, NumberWords.isChineseNumeral(simplified) ? "zhNumeral" : "han", range));
    } else if (ch === "%" && language === "zh" && latin === "") {
      pieces.push(piece(percentSymbol, "symbol", range));
    } else {
      latin += ch;
    }
  }
  flushLatin();
}

/** Splits on a separator or a predicate, leaving out empty pieces. */
function splitNonEmpty(text: string, isSeparator: (ch: string) => boolean): string[] {
  const parts: string[] = [];
  let current = "";
  for (const ch of graphemes(text)) {
    if (isSeparator(ch)) {
      if (current !== "") parts.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  if (current !== "") parts.push(current);
  return parts;
}

function appendLatinPieces(raw: string, source: Range, language: ScriptLanguage, pieces: Piece[]): void {
  let text = trimming(fold(raw).replaceAll("\u{2019}", "'").replaceAll("\u{02BC}", "'"), isSurroundingPunctuation);
  if (text === "") return;
  if (text.includes("/")) {
    const options = splitNonEmpty(text, (ch) => ch === "/").map((option) => {
      const optionPieces: Piece[] = [];
      appendLatinPieces(option, source, language, optionPieces);
      return optionPieces;
    });
    if (options.length > 1 && options.every((option) => option.length === 1 && option[0]?.kind === "word")) {
      const first = options[0]?.[0] as Piece;
      pieces.push({ ...first, alternatives: options.slice(1).map((option) => unitOf(option[0] as Piece)) });
    } else {
      pieces.push(...(options[0] ?? []));
    }
    return;
  }
  const trailing: string[] = [];

  const chars = graphemes(text);
  const firstSymbol = chars[0] !== undefined ? currencyPrefixes.get(chars[0]) : undefined;
  if (firstSymbol !== undefined) {
    text = chars.slice(1).join("");
    trailing.push(firstSymbol);
  } else if (text.startsWith("rm") && chars.length > 2 && isNumber(chars[2] as string)) {
    text = chars.slice(2).join("");
    trailing.push("<myr>");
  }
  if (text.endsWith("%")) {
    text = graphemes(text).slice(0, -1).join("");
    trailing.unshift(percentSymbol);
  } else if (text.endsWith("\u{00B0}")) {
    text = graphemes(text).slice(0, -1).join("");
    trailing.unshift("<deg>");
  }

  const number = numericValue(text);
  const ordinal = number === undefined ? digitOrdinal(text) : undefined;
  if (number !== undefined) {
    pieces.push(piece(number, "number", source));
  } else if (ordinal !== undefined) {
    pieces.push(piece(ordinal, "number", source));
  } else if (text !== "") {
    for (const part of splitNonEmpty(text, CharClass.isHyphen)) {
      const partNumber = numericValue(part);
      if (partNumber !== undefined) { pieces.push(piece(partNumber, "number", source)); continue; }
      for (const word of expandContraction(part, language)) {
        const symbol = symbolWords.get(word);
        if (symbol !== undefined) {
          pieces.push(piece(symbol, "symbol", source));
        } else {
          pieces.push(piece(language === "en" ? EnglishSpelling.american(word) : word, "word", source));
        }
      }
    }
  }
  for (const symbol of trailing) pieces.push(piece(symbol, "symbol", source));
}

function numericValue(text: string): string | undefined {
  const chars = graphemes(text);
  const first = chars[0];
  if (first === undefined || !isNumber(first) || !chars.every((c) => isNumber(c) || c === "," || c === ".")) return undefined;
  const cleanedChars = graphemes(text.replaceAll(",", ""));
  if (cleanedChars[cleanedChars.length - 1] === ".") cleanedChars.pop();
  if (!cleanedChars.every(isASCII)) {
    return cleanedChars.map((c) => digitValue(c)?.toString() ?? (c === "." ? "." : "")).join("");
  }
  return cleanedChars.join("");
}

function digitOrdinal(text: string): string | undefined {
  for (const suffix of ["st", "nd", "rd", "th"]) {
    if (!text.endsWith(suffix)) continue;
    const digits = graphemes(text).slice(0, -2);
    if (digits.length > 0 && digits.every(isASCII) && digits.every(isNumber)) {
      const value = BigInt(digits.join(""));
      return "ord" + (value > 9_223_372_036_854_775_807n ? "0" : value.toString());
    }
  }
  return undefined;
}

const englishContractions = new Map([
  ["can't", ["can", "not"]],
  ["cannot", ["can", "not"]],
  ["won't", ["will", "not"]],
  ["shan't", ["shall", "not"]],
  ["ain't", ["am", "not"]],
  ["let's", ["let", "us"]],
  ["i'm", ["i", "am"]],
]);
const pronounsWithIs = new Set(["it", "that", "what", "there", "here", "he", "she", "who", "where", "how", "when", "this"]);

function expandContraction(word: string, language: ScriptLanguage): string[] {
  const fixed = language === "en" ? englishContractions.get(word) : undefined;
  if (fixed) return [...fixed];
  if (!word.includes("'")) return [word];
  if (language !== "en") return [word.replaceAll("'", "")];
  if (word.endsWith("n't")) return [dropLast(word, 3), "not"];
  const tails: [string, string][] = [
    ["'re", "are"],
    ["'ve", "have"],
    ["'ll", "will"],
    ["'d", "would"],
  ];
  for (const [tail, expansion] of tails) {
    if (word.endsWith(tail)) return [dropLast(word, graphemes(tail).length), expansion];
  }
  if (word.endsWith("'s")) {
    const stem = dropLast(word, 2);
    if (pronounsWithIs.has(stem)) return [stem, "is"];
    return [stem + "s"];
  }
  return [word.replaceAll("'", "")];
}

const dropLast = (text: string, count: number): string => graphemes(text).slice(0, Math.max(0, graphemes(text).length - count)).join("");

function canonicaliseNumbers(pieces: Piece[], language: ScriptLanguage): Piece[] {
  const out: Piece[] = [];
  const at = (k: number): Piece => pieces[k] as Piece;
  let i = 0;
  if (language === "en" || language === "ms") {
    while (i < pieces.length) {
      if (at(i).kind !== "word") {
        out.push(at(i));
        i += 1;
        continue;
      }
      let j = i;
      const words: string[] = [];
      while (j < pieces.length && at(j).kind === "word") {
        words.push(at(j).text);
        j += 1;
      }
      let k = 0;
      const scale = NumberWords.latinScales.get(words[0] as string);
      const last = out[out.length - 1];
      if (scale !== undefined && last !== undefined && last.kind === "number" && !last.text.startsWith("ord") && last.source.upperBound === at(i).source.lowerBound) {
        const value = NumberWords.scaled(last.text, scale);
        if (value !== undefined) {
          out[out.length - 1] = piece(value, "number", { lowerBound: last.source.lowerBound, upperBound: at(i).source.upperBound });
          k = 1;
        }
      }
      while (k < words.length) {
        const match = language === "en" ? NumberWords.english(words, k) : NumberWords.malay(words, k);
        if (match && !(match.length === 1 && language === "en" && isAmbiguousEnglishOne(words, k))) {
          const first = at(i + k).source.lowerBound;
          const end = at(i + k + match.length - 1).source.upperBound;
          out.push(piece(match.value, "number", { lowerBound: first, upperBound: end }));
          k += match.length;
        } else {
          if (language === "en" && words[k] === "per" && k + 1 < words.length && words[k + 1] === "cent") {
            out.push(piece(percentSymbol, "symbol", { lowerBound: at(i + k).source.lowerBound, upperBound: at(i + k + 1).source.upperBound }));
            k += 2;
            continue;
          }
          out.push(at(i + k));
          k += 1;
        }
      }
      i = j;
    }
    return canonicalisePrices(out);
  }
  while (i < pieces.length) {
    // 百分之N -> <pct> N
    if (i + 3 < pieces.length && at(i).text === "百" && at(i + 1).text === "分" && at(i + 2).text === "之" && (at(i + 3).kind === "zhNumeral" || at(i + 3).kind === "number")) {
      out.push(piece(percentSymbol, "symbol", { lowerBound: at(i).source.lowerBound, upperBound: at(i + 2).source.upperBound }));
      i += 3;
      continue;
    }
    if (at(i).kind === "zhNumeral") {
      let j = i;
      const chars: string[] = [];
      while (j < pieces.length && (at(j).kind === "zhNumeral" || (at(j).text === "点" && j + 1 < pieces.length && at(j + 1).kind === "zhNumeral"))) {
        chars.push(at(j).text);
        j += 1;
      }
      const match = NumberWords.chinese(chars, 0);
      if (match) {
        const end = i + match.length;
        out.push(piece(match.value, "number", { lowerBound: at(i).source.lowerBound, upperBound: at(end - 1).source.upperBound }));
        i = end;
        continue;
      }
    }
    // A written number before a Chinese unit: 3万 -> 30000.
    if (at(i).kind === "number" && !at(i).text.startsWith("ord") && i + 1 < pieces.length && at(i + 1).kind === "zhNumeral") {
      const unit = graphemes(at(i + 1).text)[0];
      const scale = unit !== undefined ? NumberWords.zhScales.get(unit) : undefined;
      const value = scale !== undefined ? NumberWords.scaled(at(i).text, scale) : undefined;
      if (value !== undefined) {
        out.push(piece(value, "number", { lowerBound: at(i).source.lowerBound, upperBound: at(i + 1).source.upperBound }));
        i += 2;
        continue;
      }
    }
    // N% -> <pct> N, matching the spoken order.
    if (at(i).kind === "number" && i + 1 < pieces.length && at(i + 1).text === percentSymbol) {
      out.push(at(i + 1), at(i));
      i += 2;
      continue;
    }
    out.push(at(i));
    i += 1;
  }
  return out;
}

const currencySymbols = new Set(["<usd>", "<myr>", "<gbp>", "<eur>"]);
const centWords = new Set(["cent", "cents", "sen", "pence"]);

/** A price said in words reads as the written one: "three dollars and fifty cents" and "tiga ringgit lima puluh sen"
 *  are 3.5 and the currency, like "$3.50" and "RM3.50". Amounts drop trailing zeros, so "$3.00" is "three dollars".
 *  Cents need their word: a number straight after a price is often its own ("RM8, 42%"). The currency unit takes the
 *  cents words' source range, so ranges stay in order. */
function canonicalisePrices(split: Piece[]): Piece[] {
  // "RM" the recogniser wrote apart from its number ("RM 3.50") joins it, as written; both units cover both words, as
  // a written price's units share its one word.
  const pieces: Piece[] = [];
  for (let i = 0; i < split.length; i++) {
    const p = split[i] as Piece, next = split[i + 1], before = pieces[pieces.length - 1];
    if (p.kind === "word" && p.text === "rm" && next?.kind === "number" && !next.text.startsWith("ord") && before?.kind !== "number") {
      const source = { lowerBound: p.source.lowerBound, upperBound: next.source.upperBound };
      pieces.push(piece(next.text, "number", source), piece("<myr>", "symbol", source));
      i += 1;
    } else pieces.push(p);
  }
  const out: Piece[] = [];
  for (let i = 0; i < pieces.length; i++) {
    const amount = pieces[i] as Piece, currency = pieces[i + 1];
    if (amount.kind !== "number" || amount.text.startsWith("ord") || currency?.kind !== "symbol" || !currencySymbols.has(currency.text)) {
      out.push(amount);
      continue;
    }
    let value = amount.text, end = i + 1;
    const joiner = pieces[i + 2];
    const k = joiner?.kind === "word" && (joiner.text === "and" || joiner.text === "dan") ? i + 3 : i + 2;
    const cents = pieces[k], unit = pieces[k + 1];
    if (/^\d+$/.test(value) && cents?.kind === "number" && /^\d{1,2}$/.test(cents.text)) {
      if (unit?.kind === "word" && centWords.has(unit.text)) {
        value = `${value}.${cents.text.padStart(2, "0")}`;
        end = k + 1;
      }
    }
    if (value.includes(".")) value = value.replace(/0+$/, "").replace(/\.$/, "");
    out.push(piece(value, "number", amount.source),
      piece(currency.text, "symbol", { lowerBound: currency.source.lowerBound, upperBound: (pieces[end] as Piece).source.upperBound }));
    i = end;
  }
  return out;
}

/** "one" is usually a pronoun ("no one", "the one", "one of"); keep it as a word unless it sits next to other number
 *  words. */
const isAmbiguousEnglishOne = (words: readonly string[], k: number): boolean => words[k] === "one";

// Sound keys

const vowels = new Set(["a", "e", "i", "o", "u", "y"]);

export const SoundKey = {
  /** Consonant skeleton in the spirit of Metaphone: catches "their/there", "judges/judge's", common recogniser slips. */
  latin(word: string): string {
    const letters = [...word.toLowerCase()].filter((s) => /^[a-z]$/.test(s));
    if (letters.length === 0) return "";
    const out: string[] = [];
    let i = 0;
    const at = (k: number): string | undefined => (k >= 0 && k < letters.length ? letters[k] : undefined);
    if (letters.length >= 2) {
      const start = (letters[0] as string) + (letters[1] as string);
      if (["kn", "gn", "pn", "wr"].includes(start)) i = 1;
      if (start === "wh") {
        out.push("w");
        i = 2;
      }
    }
    const firstLetter = at(i);
    if (firstLetter !== undefined && vowels.has(firstLetter) && out.length === 0) {
      out.push("a");
      i += 1;
    }
    while (i < letters.length) {
      const c = letters[i] as string;
      const next = at(i + 1);
      let emit: string | undefined;
      let skip = 0;
      switch (c) {
        case "a": case "e": case "i": case "o": case "u": case "y":
          emit = undefined;
          break;
        case "c":
          if (next === "h") { emit = "x"; skip = 1; }
          else if (next !== undefined && ["e", "i", "y"].includes(next)) emit = "s";
          else if (next === "k") { emit = "k"; skip = 1; }
          else emit = "k";
          break;
        case "g":
          if (next === "h") { emit = i === 0 ? "k" : undefined; skip = 1; }
          else if (next !== undefined && ["e", "i", "y"].includes(next)) emit = "j";
          else emit = "k";
          break;
        case "p":
          if (next === "h") { emit = "f"; skip = 1; } else emit = "p";
          break;
        case "s":
          if (next === "h") { emit = "x"; skip = 1; } else emit = "s";
          break;
        case "t":
          if (next === "h") { emit = "0"; skip = 1; } else emit = "t";
          break;
        case "d": emit = "t"; break;
        case "q": emit = "k"; break;
        case "x": emit = "ks"; break;
        case "z": emit = "s"; break;
        case "w": case "h":
          emit = next !== undefined && vowels.has(next) ? c : undefined;
          break;
        default:
          emit = c;
      }
      if (emit !== undefined) {
        for (const e of emit) if (out[out.length - 1] !== e) out.push(e);
      }
      i += 1 + skip;
    }
    return out.join("");
  },
};

// Han readings

let simplifiedTable: Map<string, string> | undefined;
let readingTable: Map<string, string> | undefined;
let hanTable: typeof HanTable | undefined;
let hanLoading: Promise<void> | undefined;
/** The table stays out of the first download; reading a character before it has loaded is a bug, never a guess. */
function table(): typeof HanTable {
  if (!hanTable) throw new Error("The Han reading table hasn't loaded: await HanReading.load() first.");
  return hanTable;
}

export const HanReading = {
  /** Fetches the generated table (Backend.open awaits it, as tests do in their setup). */
  load(): Promise<void> {
    return hanLoading ??= import("./HanTable.generated.ts").then((module) => { hanTable = module; });
  },

  /** The "Hant-Hans" conversion for one character, from the generated table. */
  simplified(ch: string): string {
    if (!simplifiedTable) {
      simplifiedTable = new Map();
      const pairs = [...table().simplifiedPairs];
      for (let k = 0; k + 1 < pairs.length; k += 2) simplifiedTable.set(pairs[k] as string, pairs[k + 1] as string);
    }
    // The ideographic scalar is transformed even when a variation selector follows it.
    const scalars = [...canonical(ch)];
    const first = scalars[0];
    return first === undefined ? ch : (simplifiedTable.get(first) ?? first) + scalars.slice(1).join("");
  },

  /** Toneless pinyin, e.g. "我" -> "wo". Characters without a reading pass through, as the transform leaves
   *  them. */
  pinyin(text: string): string {
    if (!readingTable) {
      readingTable = new Map();
      for (const entry of table().readings.split("|")) {
        const colon = entry.indexOf(":");
        const reading = entry.slice(0, colon);
        for (const ch of entry.slice(colon + 1)) readingTable.set(ch, reading);
      }
    }
    let result = "";
    for (const ch of text) result += readingTable.get(ch) ?? ch;
    return result.toLowerCase().replaceAll(" ", "");
  },

  /** Merges sounds that Malaysian Mandarin speakers and recognisers commonly blur: zh/z, ch/c, sh/s, -ng/-n, l/n. */
  looseSound(pinyin: string): string {
    let s = pinyin;
    if (s.startsWith("zh")) s = "z" + s.slice(2);
    else if (s.startsWith("ch")) s = "c" + s.slice(2);
    else if (s.startsWith("sh")) s = "s" + s.slice(2);
    if (s.endsWith("ng")) s = s.slice(0, -1);
    if (s.startsWith("l")) s = "n" + s.slice(1);
    return s;
  },
};

export const EditDistance = {
  similarity(a: string, b: string): number {
    const x = [...a];
    const y = [...b];
    const longest = Math.max(x.length, y.length);
    if (longest === 0) return 1;
    if (x.length === 0 || y.length === 0) return 0;
    let previous = Array.from({ length: y.length + 1 }, (_, k) => k);
    let current = new Array<number>(y.length + 1).fill(0);
    for (let i = 1; i <= x.length; i++) {
      current[0] = i;
      for (let j = 1; j <= y.length; j++) {
        const cost = x[i - 1] === y[j - 1] ? 0 : 1;
        current[j] = Math.min((previous[j] as number) + 1, (current[j - 1] as number) + 1, (previous[j - 1] as number) + cost);
      }
      [previous, current] = [current, previous];
    }
    return 1 - (previous[y.length] as number) / longest;
  },
};

/** British and American spellings of a word share one key, since the recogniser spells for its locale, not the
 *  script. */
export const EnglishSpelling = {
  american(word: string): string {
    const fixed = spellingWords.get(word);
    if (fixed !== undefined) return fixed;
    const length = graphemes(word).length;
    for (const [british, american] of spellingSuffixes) {
      if (length - british.length >= 2 && word.endsWith(british)) return dropLast(word, british.length) + american;
    }
    return word;
  },
};

const spellingWords = new Map([
  ["practise", "practice"], ["practised", "practiced"], ["practises", "practices"], ["practising", "practicing"],
  ["defence", "defense"], ["offence", "offense"], ["licence", "license"], ["programme", "program"], ["programmes", "programs"],
  ["grey", "gray"],
]);

/** Longest first, so "isation" wins over "ise". */
const spellingSuffixes: [string, string][] = [
  ["isations", "izations"], ["isation", "ization"], ["ising", "izing"], ["ised", "ized"], ["ises", "izes"], ["ise", "ize"],
  ["ysing", "yzing"], ["ysed", "yzed"], ["yses", "yzes"], ["yse", "yze"],
  ["ourites", "orites"], ["ourite", "orite"], ["ourable", "orable"], ["ourhood", "orhood"], ["ouring", "oring"],
  ["ourful", "orful"], ["oured", "ored"], ["ours", "ors"], ["our", "or"],
  ["tres", "ters"], ["tre", "ter"], ["bres", "bers"], ["bre", "ber"],
];
