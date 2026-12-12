import { graphemes, isIdeographic, isLetter, isNumber } from "../Support/Text.ts";
import type { Range } from "../Support/Range.ts";
import type { ScriptLanguage } from "./Script.ts";

/** A spoken word as it appears in text, with its position in UTF-16 units (JavaScript string indices). */
export interface WordSpan {
  text: string;
  utf16Range: Range;
}

/** Splits text into the words a person says. Punctuation is dropped; numbers keep their separators and attached
 *  symbols ("1,000", "3.5", "42%", "$5", "RM5"); contractions, hyphenated words and alternatives
 *  ("morning/afternoon") stay whole. Chinese runs are segmented into words with Intl.Segmenter
 *  (WordTokenizer). */
export const WordTokenizer = {
  words(text: string, language: ScriptLanguage): WordSpan[] {
    const chars = graphemes(text);
    const offsets: number[] = [];
    let running = 0;
    for (const ch of chars) {
      offsets.push(running);
      running += ch.length;
    }
    offsets.push(running);
    const at = (k: number): string => chars[k] as string;
    const offset = (k: number): number => offsets[k] as number;

    const result: WordSpan[] = [];
    let i = 0;
    const n = chars.length;
    while (i < n) {
      const c = at(i);
      if (CharClass.isHan(c)) {
        let j = i + 1;
        while (j < n && CharClass.isHan(at(j))) j++;
        if (language === "zh") {
          const run = chars.slice(i, j).join("");
          for (const piece of segmentChinese(run)) {
            const start = offset(i) + piece.utf16Offset;
            result.push({ text: piece.text, utf16Range: { lowerBound: start, upperBound: start + piece.text.length } });
          }
        } else {
          result.push({ text: chars.slice(i, j).join(""), utf16Range: { lowerBound: offset(i), upperBound: offset(j) } });
        }
        i = j;
        continue;
      }
      const startsCurrency = CharClass.isCurrencyPrefix(c) && i + 1 < n && isNumber(at(i + 1));
      if (CharClass.isWordChar(c) || startsCurrency) {
        let j = i + 1;
        while (j < n) {
          const d = at(j);
          if (CharClass.isWordChar(d)) {
            j += 1;
            continue;
          }
          const prevIsWord = CharClass.isWordChar(at(j - 1));
          const nextIsWord = j + 1 < n && CharClass.isWordChar(at(j + 1));
          if ((CharClass.isApostrophe(d) || CharClass.isHyphen(d)) && prevIsWord && nextIsWord) {
            j += 2;
            continue;
          }
          if (d === "/" && isLetter(at(j - 1)) && j + 1 < n && isLetter(at(j + 1))) {
            j += 2;
            continue;
          }
          if ((d === "," || d === ".") && isNumber(at(j - 1)) && j + 1 < n && isNumber(at(j + 1))) {
            j += 2;
            continue;
          }
          if (CharClass.isNumberSuffix(d) && isNumber(at(j - 1))) {
            j += 1;
          }
          break;
        }
        result.push({ text: chars.slice(i, j).join(""), utf16Range: { lowerBound: offset(i), upperBound: offset(j) } });
        i = j;
        continue;
      }
      i += 1;
    }
    return result;
  },
};

interface Piece {
  text: string;
  utf16Offset: number;
}

// Made on first use, like Support/Text.ts's: making one loads ICU's dictionary.
let chineseWords: Intl.Segmenter | undefined;

/** Splits a run of Han characters into words. Intl.Segmenter (ICU's dictionary) and other segmenters draw some
 *  word boundaries differently, so token indices of a Mandarin script can differ between segmenters (character
 *  match units do not). Tests swap in recorded boundaries to compare the trackers exactly. */
export type ChineseWordSegmenter = (run: string) => string[];

const intlSegmenter: ChineseWordSegmenter = (run) => {
  // Some segmenters emit ideographic variation selectors separately. Split them without losing their UTF-16 offsets.
  // Ordinary dictionary boundaries can still differ (e.g. 我想) between segmenters.
  chineseWords ??= new Intl.Segmenter("zh-Hans", { granularity: "word" });
  return [...chineseWords.segment(run)].flatMap(({ segment }) =>
    segment.split(/([\uFE00-\uFE0F\u{E0100}-\u{E01EF}])/u).filter(Boolean));
};
let segmenter: ChineseWordSegmenter = intlSegmenter;

/** Replaces the Chinese word segmenter; undefined restores Intl.Segmenter. For tests. */
export function setChineseWordSegmenter(replacement: ChineseWordSegmenter | undefined): void {
  segmenter = replacement ?? intlSegmenter;
}

function segmentChinese(run: string): Piece[] {
  const pieces: Piece[] = [];
  let offset = 0;
  for (const text of segmenter(run)) {
    pieces.push({ text, utf16Offset: offset });
    offset += text.length;
  }
  if (pieces.length === 0) {
    let offset = 0;
    for (const ch of graphemes(run)) {
      pieces.push({ text: ch, utf16Offset: offset });
      offset += ch.length;
    }
  }
  return pieces;
}

export const CharClass = {
  isHan(c: string): boolean {
    return isIdeographic(c);
  },
  isWordChar(c: string): boolean {
    return (isLetter(c) || isNumber(c) || [...c].every((scalar) => /\p{Mn}/u.test(scalar))) && !CharClass.isHan(c);
  },
  isApostrophe: (c: string): boolean => c === "'" || c === "\u{2019}" || c === "\u{02BC}",
  isHyphen: (c: string): boolean => c === "-" || c === "\u{2010}" || c === "\u{2011}",
  isCurrencyPrefix: (c: string): boolean => c === "$" || c === "\u{00A3}" || c === "\u{20AC}",
  isNumberSuffix: (c: string): boolean => c === "%" || c === "\u{00B0}",
};
