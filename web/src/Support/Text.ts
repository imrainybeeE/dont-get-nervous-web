// Text semantics. A character is an extended grapheme cluster, and character properties read
// its first Unicode scalar. JavaScript string indices are UTF-16 offsets, which is what ranges use.

import { foldGroups, digitGroups, numericTypeExtras, foldAllMarks, foldLowMarks, foldMarkClasses,
  foldAllBases, foldPreserveBases, foldSeparateBases } from "./UnicodeTables.generated.ts";

// Made on first use: making one loads ICU's break rules, which held up the app's start by tens of milliseconds.
let graphemeSegmenter: Intl.Segmenter | undefined;

/** The string's graphemes, in order. */
export function graphemes(text: string): string[] {
  const result: string[] = [];
  graphemeSegmenter ??= new Intl.Segmenter("en", { granularity: "grapheme" });
  for (const { segment } of graphemeSegmenter.segment(text)) result.push(segment);
  return result;
}

const firstScalar = (ch: string): string => String.fromCodePoint(ch.codePointAt(0) ?? 0);

/** `isLetter`: the first scalar is Alphabetic. */
export const isLetter = (ch: string): boolean => ch.length > 0 && /\p{Alphabetic}/u.test(firstScalar(ch));

const extraNumbers = new Set(numericTypeExtras);
/** `isNumber`: the first scalar has a numeric type, including numeric ideographs. */
export const isNumber = (ch: string): boolean => ch.length > 0 && (/\p{N}/u.test(firstScalar(ch)) || extraNumbers.has(firstScalar(ch)));

let wholeNumbers: Map<string, number> | undefined;
/** A digit value requires a single scalar, unlike isNumber. */
export function digitValue(ch: string): number | undefined {
  if (/^[0-9]$/.test(ch)) return Number(ch);
  if (!wholeNumbers) {
    wholeNumbers = new Map();
    for (const [value, scalars] of digitGroups) for (const scalar of scalars) wholeNumbers.set(scalar, value);
  }
  return wholeNumbers.get(ch);
}

/** `isWhitespace`: the first scalar is White_Space. */
export const isWhitespace = (ch: string): boolean => ch.length > 0 && /\p{White_Space}/u.test(firstScalar(ch));

/** `isNewline`. */
export function isNewline(ch: string): boolean {
  const scalar = ch.codePointAt(0);
  return scalar !== undefined && ((scalar >= 0x0a && scalar <= 0x0d) || scalar === 0x85 || scalar === 0x2028 || scalar === 0x2029);
}

/** `isPunctuation`: the first scalar is in General Category P. */
export const isPunctuation = (ch: string): boolean => ch.length > 0 && /\p{P}/u.test(firstScalar(ch));

/** Whether the first scalar is ideographic. */
export const isIdeographic = (ch: string): boolean => ch.length > 0 && /\p{Ideographic}/u.test(firstScalar(ch));

/** `isASCII`. */
export const isASCII = (ch: string): boolean => ch === "\r\n" || (ch.length === 1 && (ch.codePointAt(0) ?? 128) < 128);

// Trimming (works on Unicode scalars)

/** Whitespace: General Category Zs, tab, and ZERO WIDTH SPACE. */
export const isWhitespaceScalar = (scalar: string): boolean => scalar === "\t" || scalar === "\u200B" || /\p{Zs}/u.test(scalar);
/** Newline scalars. */
export const isNewlineScalar = (scalar: string): boolean => /[\n\u000b\f\r\u0085\u2028\u2029]/u.test(scalar);
export const isWhitespaceOrNewlineScalar = (scalar: string): boolean => isWhitespaceScalar(scalar) || isNewlineScalar(scalar);
/** Punctuation scalars: General Category P. */
export const isPunctuationScalar = (scalar: string): boolean => /\p{P}/u.test(scalar);

/** Trims scalars that pass `test` from both ends. */
export function trimming(text: string, test: (scalar: string) => boolean): string {
  const scalars = [...text];
  let start = 0;
  let end = scalars.length;
  while (start < end && test(scalars[start] as string)) start++;
  while (end > start && test(scalars[end - 1] as string)) end--;
  return scalars.slice(start, end).join("");
}

/** Trims whitespace from both ends. */
export const trimmingWhitespaces = (text: string): string => trimming(text, isWhitespaceScalar);
/** Trims whitespace and newlines from both ends. */
export const trimmingWhitespacesAndNewlines = (text: string): string => trimming(text, isWhitespaceOrNewlineScalar);

// Folding

let scalarFolds: Map<string, string> | undefined;
const allMarks = new Set(foldAllMarks);
const lowMarks = new Set(foldLowMarks);
const markClasses = new Map<string, number>();
for (const [value, scalars] of foldMarkClasses) for (const scalar of scalars) markClasses.set(scalar, value);

function inRanges(code: number, ranges: readonly (readonly [number, number])[]): boolean {
  let lo = 0;
  let hi = ranges.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const [start, end] = ranges[mid] as readonly [number, number];
    if (code < start) hi = mid;
    else if (code > end) lo = mid + 1;
    else return true;
  }
  return false;
}

/** Folding works on scalars and consumes following marks contextually. It does not normalize the final string:
 * standalone marks, compatibility ideographs and decomposed Hangul can survive unchanged. */
export function fold(text: string): string {
  if (!scalarFolds) {
    scalarFolds = new Map();
    for (const [value, scalars] of foldGroups) for (const scalar of scalars) scalarFolds.set(scalar, value);
  }
  const scalars = [...text];
  let result = "";
  for (let i = 0; i < scalars.length; i++) {
    const scalar = scalars[i] as string;
    const code = scalar.codePointAt(0) as number;
    result += scalarFolds.get(scalar) ?? scalar;
    if (!allMarks.has(scalars[i + 1] ?? "") || inRanges(code, foldSeparateBases)) continue;
    const all = inRanges(code, foldAllBases);
    const preserve = inRanges(code, foldPreserveBases);
    if (!preserve) {
      while ((all ? allMarks : lowMarks).has(scalars[i + 1] ?? "")) i++;
    }
    const retained: string[] = [];
    while (allMarks.has(scalars[i + 1] ?? "")) retained.push(scalars[++i] as string);
    // The retained non-base scalars are ordered by combining class.
    retained.sort((a, b) => (markClasses.get(a) ?? 0) - (markClasses.get(b) ?? 0));
    result += retained.join("");
  }
  return result;
}

// String identity

/** Each scalar's full lowercase mapping, with no context. JavaScript's `toLowerCase` also
 *  applies the final-sigma rule (word-final "Σ" becomes "ς"); this always gives "σ". */
export function fullLowercased(text: string): string {
  return text.replaceAll("Σ", "σ").toLowerCase();
}

/** A key that is equal for canonically equivalent strings ("é" precomposed or as "e"
 *  plus a combining accent). Use it for comparisons, Set members and Map keys of user text. */
export function canonical(text: string): string {
  return text.normalize("NFC");
}
