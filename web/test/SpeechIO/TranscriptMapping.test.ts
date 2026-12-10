import { afterEach, describe, expect, test } from "vitest";
import { ScriptDocument } from "../../src/ScriptModel/ScriptDocument.ts";
import type { ScriptLanguage } from "../../src/ScriptModel/Script.ts";
import { setChineseWordSegmenter } from "../../src/ScriptModel/WordTokenizer.ts";
import type { HeardWord, TranscriptEvent } from "../../src/ScriptTracking/Types.ts";
import { CaptureProcessor } from "../../src/SpeechIO/CaptureProcessor.ts";
import { ContextualStrings } from "../../src/SpeechIO/ContextualStrings.ts";
import { TranscriptMapping } from "../../src/SpeechIO/TranscriptMapping.ts";

// The Web Speech API gives a result's
// text and one confidence, so those inputs become a transcript and the alternative's confidence, and final words are
// untimed.
function final(text: string, end: number, confidence?: number, language: ScriptLanguage = "en"): TranscriptEvent {
  return TranscriptMapping.event({ text, end, isFinal: true, confidence }, language);
}

function words(event: TranscriptEvent): HeardWord[] {
  if (event.kind !== "final" && event.kind !== "volatile") throw new Error(`not a words event: ${event.kind}`);
  return event.words;
}

describe("TranscriptMapping", () => {
  test("volatile result is untimed words", () => {
    const event = TranscriptMapping.event({ text: "Good morning, judges", end: 1.6, isFinal: false, confidence: 0.4 }, "en");
    expect(event).toEqual({ kind: "volatile", words: [{ text: "Good" }, { text: "morning," }, { text: "judges" }], at: 1.6 });
  });

  test("final result gives each word the result's confidence", () => {
    expect(final(" Today I", 2.1, 0.88)).toEqual({
      kind: "final",
      words: [
        { text: "Today", confidence: 0.88 },
        { text: "I", confidence: 0.88 },
      ],
      at: 2.1,
    });
  });

  test("trailing punctuation stays for dictation and loose punctuation goes", () => {
    expect(words(final(" don't, 42% 2026. —", 1.6, 0.7)).map((w) => w.text)).toEqual(["don't,", "42%", "2026."]);
  });

  test("Mandarin phrase is split into words", () => {
    const heard = words(final("今天天气很好", 1.2, 0.95, "zh"));
    expect(heard.map((w) => w.text).join("")).toBe("今天天气很好");
    expect(heard.length).toBeGreaterThan(1);
    expect(heard.every((w) => w.confidence === 0.95)).toBe(true);
  });

  test("a zero confidence (none reported) gives words without confidence", () => {
    expect(final("hello there", 0.8, 0)).toEqual({ kind: "final", words: [{ text: "hello" }, { text: "there" }], at: 0.8 });
    expect(final("hello there", 0.8)).toEqual({ kind: "final", words: [{ text: "hello" }, { text: "there" }], at: 0.8 });
  });
});

describe("ContextualStrings", () => {
  afterEach(() => setChineseWordSegmenter(undefined));

  test("picks names, jargon and mixed case in script order", () => {
    const document = new ScriptDocument(
      "Good morning. Today Aisyah and I present our eBay app for AIA 2027. It uses COVID19 data and photosynthesis. Aisyah built it.",
      "en",
    );
    expect(ContextualStrings.from(document)).toEqual(["Aisyah", "eBay", "AIA", "COVID19", "photosynthesis"]);
  });

  test("skips sentence starts and numbers", () => {
    const document = new ScriptDocument("Today we sold 42% more. Bananas cost $5 in 2026.", "en");
    expect(ContextualStrings.from(document)).toEqual([]);
  });

  test("respects the limit", () => {
    const document = new ScriptDocument("We met Alice, Bob, Carol, Dave and Erin.", "en");
    expect(ContextualStrings.from(document, 2)).toEqual(["Alice", "Bob"]);
  });

  test("Mandarin keeps content words of two or more characters", () => {
    // Intl.Segmenter splits 科学家 where other segmenters keep it whole; use those words.
    setChineseWordSegmenter(segmentingInto(["我们", "的", "科学家", "发现", "睡眠", "很", "重要"]));
    const document = new ScriptDocument("我们的科学家发现睡眠很重要。", "zh");
    const strings = ContextualStrings.from(document);
    expect(strings).toContain("科学家");
    expect(strings).not.toContain("我们");
    expect(strings.every((s) => [...new Intl.Segmenter("zh", { granularity: "grapheme" }).segment(s)].length >= 2)).toBe(true);
  });
});

/** A segmenter that splits a run into these words, longest first, and any other character on its own. */
function segmentingInto(words: string[]): (run: string) => string[] {
  return (run) => {
    const pieces: string[] = [];
    for (let at = 0; at < run.length; ) {
      const word = words.filter((w) => run.startsWith(w, at)).sort((a, b) => b.length - a.length)[0] ?? run.charAt(at);
      pieces.push(word);
      at += word.length;
    }
    return pieces;
  };
}

describe("SpeechModels", () => {
  // A browser has one recogniser, so there is no transcriber kind to test.
  test("level meter maps silence and full scale", () => {
    const samples = new Float32Array(160);
    expect(CaptureProcessor.level(samples)).toBe(0);
    for (let index = 0; index < 160; index += 1) samples[index] = index % 2 === 0 ? 1 : -1;
    expect(CaptureProcessor.level(samples)).toBe(1);
  });
});

describe("Punctuation", () => {
  test("Chinese punctuation stays with its word", () => {
    const heard = TranscriptMapping.wordsKeepingPunctuation("今天我想谈谈学生的问题。很多人害怕。", "zh");
    expect(heard.map((w) => w.text).join("")).toBe("今天我想谈谈学生的问题。很多人害怕。");
  });
});
