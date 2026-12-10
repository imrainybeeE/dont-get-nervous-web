import type { Range } from "../Support/Range.ts";
import { canonical, graphemes, isNewline, isWhitespace, fullLowercased, trimmingWhitespaces } from "../Support/Text.ts";
import { EnglishLexicon } from "./EnglishLexicon.ts";
import { Unitizer, type MatchUnit } from "./MatchUnit.ts";
import { ScriptRevision, type Script, type ScriptLanguage } from "./Script.ts";
import { WordTokenizer, type WordSpan } from "./WordTokenizer.ts";

export interface ScriptSection {
  index: number;
  /** Undefined for the untitled section before the first heading. */
  title?: string | undefined;
  headingUTF16Range?: Range | undefined;
  paragraphRange: Range;
  tokenRange: Range;
}

export interface ScriptParagraph {
  index: number;
  section: number;
  utf16Range: Range;
  sentenceRange: Range;
  tokenRange: Range;
}

/** A sentence, or a line of a multi-line paragraph (poems and pantun are memorised line by line). */
export interface ScriptSentence {
  index: number;
  paragraph: number;
  utf16Range: Range;
  tokenRange: Range;
}

export interface ScriptToken {
  index: number;
  text: string;
  utf16Range: Range;
  sentence: number;
  paragraph: number;
  /** Nouns, verbs, adjectives, adverbs, numbers and names. Function words ("the", "yang", "的") are false. */
  isContentWord: boolean;
  /** The match units this token produced. Number words merged into one unit share the same range. */
  unitRange: Range;
}

interface Line {
  text: string;
  utf16Range: Range;
}

/** A script parsed for rehearsal: structure, spoken tokens and match units. Derived from the body; never persisted. */
export class ScriptDocument {
  readonly body: string;
  readonly language: ScriptLanguage;
  readonly revision: ScriptRevision;
  readonly sections: readonly ScriptSection[];
  readonly paragraphs: readonly ScriptParagraph[];
  readonly sentences: readonly ScriptSentence[];
  readonly tokens: readonly ScriptToken[];
  readonly units: readonly MatchUnit[];
  /** Stage directions: text in round or square brackets on one line. Shown on the page, never spoken. */
  readonly cues: readonly Range[];
  /** The first token after each stage direction. The speaker may be acting the direction out, so a pause before it
   *  is expected. */
  readonly tokensAfterCues: ReadonlySet<number>;

  constructor(script: Script);
  constructor(body: string, language: ScriptLanguage);
  constructor(scriptOrBody: Script | string, maybeLanguage?: ScriptLanguage) {
    const body = typeof scriptOrBody === "string" ? scriptOrBody : scriptOrBody.body;
    const language = typeof scriptOrBody === "string" ? (maybeLanguage as ScriptLanguage) : scriptOrBody.language;
    this.body = body;
    this.language = language;
    this.revision = ScriptRevision.make(body, language);

    const sections: ScriptSection[] = [];
    const paragraphs: ScriptParagraph[] = [];
    const sentences: ScriptSentence[] = [];
    const tokens: ScriptToken[] = [];
    const units: MatchUnit[] = [];
    const cues = ScriptDocument.cueRanges(body);

    const blocks: Line[][] = [];
    let currentBlock: Line[] = [];
    for (const line of ScriptDocument.lines(body)) {
      if (graphemes(line.text).every(isWhitespace)) {
        if (currentBlock.length > 0) blocks.push(currentBlock);
        currentBlock = [];
      } else {
        currentBlock.push(line);
      }
    }
    if (currentBlock.length > 0) blocks.push(currentBlock);

    const closeLastSection = (): void => {
      const last = sections.pop();
      if (last) {
        sections.push({
          ...last,
          paragraphRange: { lowerBound: last.paragraphRange.lowerBound, upperBound: paragraphs.length },
          tokenRange: { lowerBound: last.tokenRange.lowerBound, upperBound: tokens.length },
        });
      }
    };
    const openSection = (title: string | undefined, heading: Range | undefined): void => {
      closeLastSection();
      sections.push({
        index: sections.length,
        title,
        headingUTF16Range: heading,
        paragraphRange: { lowerBound: paragraphs.length, upperBound: paragraphs.length },
        tokenRange: { lowerBound: tokens.length, upperBound: tokens.length },
      });
    };

    for (const original of blocks) {
      const block = [...original];
      const first = block[0] as Line;
      const firstTrimmed = trimmingWhitespaces(first.text);
      if (firstTrimmed.startsWith("#")) {
        const title = trimmingWhitespaces(firstTrimmed.replace(/^#+/, ""));
        openSection(title === "" ? undefined : title, first.utf16Range);
        block.shift();
        if (block.length === 0) continue;
      } else if (sections.length === 0) {
        openSection(undefined, undefined);
      }

      const paragraphIndex = paragraphs.length;
      const paragraphTokenStart = tokens.length;
      const sentenceStart = sentences.length;
      const paragraphRange: Range = {
        lowerBound: (block[0] as Line).utf16Range.lowerBound,
        upperBound: (block[block.length - 1] as Line).utf16Range.upperBound,
      };

      for (const line of block) {
        for (const sentenceRange of ScriptDocument.sentenceRanges(line, language)) {
          const sentenceText = ScriptDocument.substring(body, sentenceRange);
          const words = WordTokenizer.words(sentenceText, language).filter((word) => {
            const start = sentenceRange.lowerBound + word.utf16Range.lowerBound;
            return !cues.some((cue) => start >= cue.lowerBound && start < cue.upperBound);
          });
          if (words.length === 0) continue;
          const sentenceIndex = sentences.length;
          const firstToken = tokens.length;
          const contentFlags = ScriptDocument.contentFlags(words, language);
          const sentenceUnits = Unitizer.units(
            words.map((w) => w.text),
            language,
          );
          const unitBase = units.length;

          const tokenUnitRanges: (Range | undefined)[] = new Array<Range | undefined>(words.length).fill(undefined);
          sentenceUnits.forEach((unit, offset) => {
            for (let source = unit.sourceRange.lowerBound; source < unit.sourceRange.upperBound; source++) {
              const absolute = unitBase + offset;
              const existing = tokenUnitRanges[source];
              tokenUnitRanges[source] = existing
                ? { lowerBound: existing.lowerBound, upperBound: absolute + 1 }
                : { lowerBound: absolute, upperBound: absolute + 1 };
            }
          });
          for (const unit of sentenceUnits) {
            units.push({
              ...unit,
              sourceRange: {
                lowerBound: unit.sourceRange.lowerBound + firstToken,
                upperBound: unit.sourceRange.upperBound + firstToken,
              },
            });
          }
          words.forEach((word, offset) => {
            const start = sentenceRange.lowerBound + word.utf16Range.lowerBound;
            tokens.push({
              index: tokens.length,
              text: word.text,
              utf16Range: { lowerBound: start, upperBound: start + (word.utf16Range.upperBound - word.utf16Range.lowerBound) },
              sentence: sentenceIndex,
              paragraph: paragraphIndex,
              isContentWord: contentFlags[offset] as boolean,
              unitRange: tokenUnitRanges[offset] ?? { lowerBound: units.length, upperBound: units.length },
            });
          });
          sentences.push({
            index: sentenceIndex,
            paragraph: paragraphIndex,
            utf16Range: sentenceRange,
            tokenRange: { lowerBound: firstToken, upperBound: tokens.length },
          });
        }
      }
      if (tokens.length <= paragraphTokenStart) continue;
      paragraphs.push({
        index: paragraphIndex,
        section: sections.length - 1,
        utf16Range: paragraphRange,
        sentenceRange: { lowerBound: sentenceStart, upperBound: sentences.length },
        tokenRange: { lowerBound: paragraphTokenStart, upperBound: tokens.length },
      });
    }
    if (sections.length === 0) openSection(undefined, undefined);
    closeLastSection();

    this.sections = sections;
    this.paragraphs = paragraphs;
    this.sentences = sentences;
    this.tokens = tokens;
    this.units = units;
    this.cues = cues;
    const after = new Set<number>();
    for (const cue of cues) {
      const token = tokens.find((t) => t.utf16Range.lowerBound >= cue.upperBound);
      if (token) after.add(token.index);
    }
    this.tokensAfterCues = after;
  }

  text(utf16: Range): string {
    return ScriptDocument.substring(this.body, utf16);
  }

  textOfSentence(index: number): string {
    return this.text((this.sentences[index] as ScriptSentence).utf16Range);
  }

  textOfParagraph(index: number): string {
    return this.text((this.paragraphs[index] as ScriptParagraph).utf16Range);
  }

  /** The token a match unit belongs to (its first source token). */
  tokenForUnit(unit: number): number {
    return (this.units[unit] as MatchUnit).sourceRange.lowerBound;
  }

  // Parsing helpers

  static lines(body: string): Line[] {
    const result: Line[] = [];
    let start = 0;
    let offset = 0;
    let current = "";
    let previousWasCR = false;
    for (const ch of graphemes(body)) {
      const width = ch.length;
      if (ch === "\n" || ch === "\r\n" || ch === "\r") {
        if (!(previousWasCR && ch === "\n")) result.push({ text: current, utf16Range: { lowerBound: start, upperBound: offset } });
        current = "";
        offset += width;
        start = offset;
        previousWasCR = ch === "\r";
        continue;
      }
      previousWasCR = false;
      current += ch;
      offset += width;
    }
    result.push({ text: current, utf16Range: { lowerBound: start, upperBound: offset } });
    return result;
  }

  static sentenceRanges(line: Line, language: ScriptLanguage): Range[] {
    const text = line.text;
    const ranges: Range[] = [];
    for (const { segment, index } of mergedSentences(text, language)) {
      const chars = graphemes(segment);
      let trimmed = segment.length;
      while (chars.length > 0 && isWhitespace(chars[chars.length - 1] as string)) trimmed -= (chars.pop() as string).length;
      if (chars.length === 0) continue;
      ranges.push({ lowerBound: line.utf16Range.lowerBound + index, upperBound: line.utf16Range.lowerBound + index + trimmed });
    }
    if (ranges.length === 0) return [line.utf16Range];
    return ranges;
  }

  private static readonly cueBrackets = new Map([
    ["(", ")"],
    ["[", "]"],
    ["\u{FF08}", "\u{FF09}"],
    ["\u{3010}", "\u{3011}"],
    ["\u{FF3B}", "\u{FF3D}"],
  ]);

  static cueRanges(body: string): Range[] {
    const cues: Range[] = [];
    let open: { start: number; closer: string } | undefined;
    let offset = 0;
    for (const ch of graphemes(body)) {
      if (isNewline(ch)) {
        open = undefined;
      } else if (open) {
        if (ch === open.closer) {
          cues.push({ lowerBound: open.start, upperBound: offset + ch.length });
          open = undefined;
        }
      } else {
        const closer = ScriptDocument.cueBrackets.get(ch);
        if (closer !== undefined) open = { start: offset, closer };
      }
      offset += ch.length;
    }
    return cues;
  }

  static substring(body: string, range: Range): string {
    if (range.lowerBound < 0 || range.upperBound > body.length || range.lowerBound > range.upperBound) return "";
    return body.slice(range.lowerBound, range.upperBound);
  }

  static contentFlags(words: readonly WordSpan[], language: ScriptLanguage): boolean[] {
    const flags = words.map((word) => !FunctionWords.contains(word.text, language));
    if (language !== "en") return flags;
    // Closed-class words get no content flag; the browser has no part-of-speech
    // tagger, so the closed classes come from a word list with context rules for words that change class.
    const folded = words.map((word) => fullLowercased(word.text));
    return flags.map((flag, i) => flag && !EnglishLexicon.isClosedClass(folded, i));
  }
}

/** The abbreviations that stay with a following capitalised word in English, where ICU's sentence
 *  rules (Intl.Segmenter) end a sentence: measured over common abbreviations and every single
 *  initial. In Malay it splits after them, as ICU does. */
const englishAbbreviations = new Set([
  "Mr.", "Mrs.", "Ms.", "Dr.", "Prof.", "Mt.", "Col.", "Capt.", "Lt.", "Sgt.", "Rev.", "Rep.", "Maj.", "Pvt.", "Mgr.",
  "Dept.", "Est.", "Ed.", "Sq.", "Op.", "Approx.", "vs.", "e.g.", "i.e.", "pp.", "a.m.", "A.M.", "P.M.",
  "Jan.", "Feb.", "Mar.", "Jun.", "Aug.", "Sep.", "Sept.", "Nov.", "Dec.", "Fri.",
  "Ph.D.", "M.D.", "B.A.", "M.A.", "LL.B.", "U.S.", "U.K.", "E.U.", "D.C.", "N.Y.", "L.A.", "A.D.",
  ..."ABDEFGIKLMOQSTUXZ".split("").map((letter) => `${letter}.`),
]);

function mergedSentences(text: string, language: ScriptLanguage): { segment: string; index: number }[] {
  const segments = [...sentenceSegmenter(language).segment(text)].map(({ segment, index }) => ({ segment, index }));
  if (language !== "en") return segments;
  const merged: { segment: string; index: number }[] = [];
  for (const next of segments) {
    const previous = merged[merged.length - 1];
    const lastWord = previous?.segment.trimEnd().split(/\s+/u).pop()?.replace(/^[\p{Ps}\p{Pi}"']+/u, "");
    if (previous && lastWord !== undefined && englishAbbreviations.has(lastWord) && /^\p{Lu}/u.test(next.segment)) {
      previous.segment += next.segment;
    } else {
      merged.push(next);
    }
  }
  return merged;
}

const sentenceSegmenters = new Map<ScriptLanguage, Intl.Segmenter>();
function sentenceSegmenter(language: ScriptLanguage): Intl.Segmenter {
  let segmenter = sentenceSegmenters.get(language);
  if (!segmenter) {
    segmenter = new Intl.Segmenter(language === "zh" ? "zh-Hans" : language, { granularity: "sentence" });
    sentenceSegmenters.set(language, segmenter);
  }
  return segmenter;
}

export const FunctionWords = {
  contains(word: string, language: ScriptLanguage): boolean {
    const folded = canonical(fullLowercased(word));
    switch (language) {
      case "en":
        return FunctionWords.english.has(folded);
      case "ms":
        return FunctionWords.malay.has(folded);
      case "zh":
        return FunctionWords.chinese.has(folded);
    }
  },

  english: new Set([
    "a", "an", "the", "and", "or", "but", "of", "to", "in", "on", "at", "for", "with", "by", "from", "as", "is", "are",
    "was", "were", "be", "been", "it", "its", "this", "that", "these", "those", "i", "you", "he", "she", "we", "they",
    "me", "him", "her", "us", "them", "my", "your", "our", "their", "so", "if", "then", "than", "do", "does", "did",
    "um", "uh", "not",
  ]),
  malay: new Set([
    "yang", "dan", "di", "ke", "dari", "ini", "itu", "untuk", "dengan", "pada", "adalah", "ialah", "akan", "telah",
    "sudah", "saya", "kami", "kita", "anda", "awak", "dia", "mereka", "ia", "juga", "atau", "tetapi", "kerana",
    "sebab", "oleh", "dalam", "seperti", "lagi", "pun", "lah", "kah", "tidak", "bukan", "para", "sang",
  ]),
  chinese: new Set([
    "的", "了", "是", "在", "和", "与", "及", "我", "你", "他", "她", "它", "们", "我们", "你们", "他们", "这", "那",
    "这个", "那个", "也", "就", "都", "而", "着", "吗", "呢", "吧", "啊", "把", "被", "让", "给", "很",
  ]),
};

/** Articles, pronouns, particles and the like: words recognisers mix up most and that carry least meaning. The
 *  `ScriptLanguage.isFunctionWord`. */
export function isFunctionWord(language: ScriptLanguage, word: string): boolean {
  return FunctionWords.contains(word, language);
}
