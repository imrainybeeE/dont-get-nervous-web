import { type ScriptLanguage, type WordSpan, WordTokenizer } from "../ScriptModel/index.ts";
import type { HeardWord, TranscriptEvent } from "../ScriptTracking/index.ts";
import { isPunctuationScalar } from "../Support/Text.ts";

/** One recognised stretch of speech, as the recogniser reported it. The Web Speech API gives text and one confidence
 *  per result, not per-word time and confidence runs. */
export interface RecognizedResult {
  text: string;
  /** Take-timeline time the result ends. */
  end: number;
  /** Reported beginning of the segment; absent when the browser supplies no timing. */
  start?: number | undefined;
  isFinal: boolean;
  /** The alternative's confidence. Browsers report 0 when they have none (Chrome does for interim results and its
   *  on-device recogniser), so 0 reads as unknown: taken at face value it would grade every word as a mishearing. */
  confidence?: number | undefined;
}

/** Turns one recogniser result into the event the rehearsal engine reads. */
export const TranscriptMapping = {
  event(result: RecognizedResult, language: ScriptLanguage): TranscriptEvent {
    const words = TranscriptMapping.wordsKeepingPunctuation(result.text, language);
    if (!result.isFinal) {
      return { kind: "volatile", words: words.map((w) => ({ text: w.text })), at: result.end };
    }
    const confidence = result.confidence !== undefined && Number.isFinite(result.confidence) && result.confidence > 0 && result.confidence <= 1 ? result.confidence : undefined;
    // Distribute a reported segment range over its words. Without a start time, leave multiword timing unknown;
    // a reported single-word end is provided separately by Transcription.
    const start = result.start;
    return { kind: "final", words: words.map((w, i): HeardWord => {
      if (start === undefined) return { text: w.text, confidence };
      const duration = Math.max(0, result.end - start);
      return { text: w.text, confidence, start: start + duration * i / words.length, end: start + duration * (i + 1) / words.length };
    }), at: result.end };
  },

  /** Words with the punctuation written straight after them ("judges.", "学生，"), so dictated drafts keep their
   *  sentences. Matching ignores punctuation, so tracking is unaffected. */
  wordsKeepingPunctuation(text: string, language: ScriptLanguage): WordSpan[] {
    const spans = WordTokenizer.words(text, language);
    return spans.map((span, index) => {
      const limit = spans[index + 1]?.utf16Range.lowerBound ?? text.length;
      let end = span.utf16Range.upperBound;
      // Reads one UTF-16 unit at a time here, so a surrogate (no scalar on its own) stops the scan.
      while (end < limit && !isSurrogate(text.charCodeAt(end)) && isPunctuationScalar(text.charAt(end))) {
        end += 1;
      }
      const range = { lowerBound: span.utf16Range.lowerBound, upperBound: end };
      return { text: text.slice(range.lowerBound, range.upperBound), utf16Range: range };
    });
  },
};

const isSurrogate = (unit: number): boolean => unit >= 0xd800 && unit <= 0xdfff;
