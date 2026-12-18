import { describe, expect, test } from "vitest";
import { ScriptDocument } from "../../src/ScriptModel/ScriptDocument.ts";
import { MatchUnit, Unitizer } from "../../src/ScriptModel/MatchUnit.ts";
import type { ScriptLanguage } from "../../src/ScriptModel/Script.ts";
import { TokenRemap } from "../../src/ScriptModel/TokenRemap.ts";
import { WordTokenizer } from "../../src/ScriptModel/WordTokenizer.ts";
import { contains, overlaps } from "../../src/Support/Range.ts";

describe("Tokenizer", () => {
  test("english keeps contractions, numbers and symbols", () => {
    const words = WordTokenizer.words("Don't panic: 42% of us paid $5, RM5 or 1,000.50 — well-known “facts”.", "en");
    expect(words.map((w) => w.text)).toEqual(["Don't", "panic", "42%", "of", "us", "paid", "$5", "RM5", "or", "1,000.50", "well-known", "facts"]);
  });

  test("UTF-16 ranges point back into the text", () => {
    const text = "Hi 👋 judges, café time.";
    const words = WordTokenizer.words(text, "en");
    expect(words.map((w) => text.slice(w.utf16Range.lowerBound, w.utf16Range.upperBound))).toEqual(words.map((w) => w.text));
    expect(words.map((w) => w.text)).toEqual(["Hi", "judges", "café", "time"]);
  });

  test("Chinese is segmented", () => {
    const words = WordTokenizer.words("我们今天学习，2026年很重要。", "zh");
    expect(words.map((w) => w.text).join("")).toBe("我们今天学习2026年很重要");
    expect(words.length).toBeGreaterThanOrEqual(5);
  });

  test("Malay words", () => {
    const words = WordTokenizer.words("Selamat pagi, hakim-hakim yang dihormati!", "ms");
    expect(words.map((w) => w.text)).toEqual(["Selamat", "pagi", "hakim-hakim", "yang", "dihormati"]);
  });
});

describe("Unitizer", () => {
  const keys = (words: string[], language: ScriptLanguage): string[] => Unitizer.units(words, language).map((u) => u.key);
  const first = (word: string, language: ScriptLanguage): MatchUnit => Unitizer.units([word], language)[0] as MatchUnit;

  test("English numbers match digits", () => {
    expect(keys(["forty", "two", "percent"], "en")).toEqual(["#42", "<pct>"]);
    expect(keys(["42%"], "en")).toEqual(["#42", "<pct>"]);
    expect(keys(["twenty", "twenty", "six"], "en")).toEqual(["#2026"]);
    expect(keys(["2026"], "en")).toEqual(["#2026"]);
    expect(keys(["two", "thousand", "and", "twenty", "six"], "en")).toEqual(["#2026"]);
    expect(keys(["nineteen", "oh", "five"], "en")).toEqual(["#1905"]);
    expect(keys(["three", "point", "five"], "en")).toEqual(["#3.5"]);
    expect(keys(["a", "hundred", "people"], "en")).toEqual(["#100", "people"]);
    expect(keys(["one", "of", "us"], "en")).toEqual(["one", "of", "us"]);
    expect(keys(["twenty", "first"], "en")).toEqual(["#ord21"]);
    expect(keys(["21st"], "en")).toEqual(["#ord21"]);
    expect(keys(["five", "dollars"], "en")).toEqual(["#5", "<usd>"]);
    expect(keys(["$5"], "en")).toEqual(["#5", "<usd>"]);
    expect(keys(["per", "cent"], "en")).toEqual(["<pct>"]);
    expect(keys(["1,000"], "en")).toEqual(["#1000"]);
  });

  test("punctuation around a word is ignored", () => {
    expect(keys(["judges.", "“Hello,", "42%."], "en")).toEqual(["judges", "hello", "#42", "<pct>"]);
    expect(keys(["学生，", "问题。"], "zh")).toEqual(["学", "生", "问", "题"]);
    expect(keys(["—"], "en")).toEqual([]);
  });

  test("English contractions expand both ways", () => {
    expect(keys(["don't"], "en")).toEqual(["do", "not"]);
    expect(keys(["can't"], "en")).toEqual(["can", "not"]);
    expect(keys(["cannot"], "en")).toEqual(["can", "not"]);
    expect(keys(["it's"], "en")).toEqual(["it", "is"]);
    expect(keys(["judge's"], "en")).toEqual(["judges"]);
    expect(keys(["Don’t"], "en")).toEqual(["do", "not"]);
  });

  test("Malay numbers", () => {
    expect(keys(["empat", "puluh", "dua", "peratus"], "ms")).toEqual(["#42", "<pct>"]);
    expect(keys(["dua", "belas"], "ms")).toEqual(["#12"]);
    expect(keys(["seribu", "sembilan", "ratus"], "ms")).toEqual(["#1900"]);
    expect(keys(["dua", "ribu", "dua", "puluh", "enam"], "ms")).toEqual(["#2026"]);
    expect(keys(["RM5"], "ms")).toEqual(["#5", "<myr>"]);
    expect(keys(["lima", "ringgit"], "ms")).toEqual(["#5", "<myr>"]);
  });

  test("a price said in words matches the written price", () => {
    for (const said of [["three", "dollars", "and", "fifty", "cents"], ["three", "dollars", "fifty", "cents"], ["three", "point", "five", "dollars"]]) {
      expect(keys(said, "en")).toEqual(keys(["$3.50"], "en"));
    }
    expect(keys(["three", "ringgit", "fifty", "sen"], "en")).toEqual(keys(["RM3.50"], "en"));
    expect(keys(["tiga", "ringgit", "lima", "puluh", "sen"], "ms")).toEqual(keys(["RM3.50"], "ms"));
    expect(keys(["tiga", "ringgit", "dan", "lima", "sen"], "ms")).toEqual(keys(["RM3.05"], "ms"));
    expect(keys(["three", "dollars"], "en")).toEqual(keys(["$3.00"], "en"));
    // A number after a price without a cents word stays its own number.
    expect(keys(["RM8", "42%"], "en")).toEqual(["#8", "<myr>", "#42", "<pct>"]);
  });

  test("titles, times, split prices and hyphenated numbers match the way they are said or written", () => {
    // Script text and heard words both go through the tokenizer, then the unitizer; the tracker compares units by
    // similarity, where 1 is the same word.
    const units = (text: string, language: ScriptLanguage) => Unitizer.units(WordTokenizer.words(text, language).map(w => w.text), language);
    const same = (a: string, b: string, language: ScriptLanguage = "en") => {
      const written = units(a, language), said = units(b, language);
      expect(said).toHaveLength(written.length);
      expect(said.map((u, i) => MatchUnit.similarity(written[i] as MatchUnit, u))).toEqual(written.map(() => 1));
    };
    same("7:30 pm", "seven thirty pm");
    same("Mr. Lee", "mister Lee");
    same("Mrs. Lee", "missus Lee");
    same("Dr. Tan", "doctor Tan");
    same("Prof. Tan", "professor Tan");
    same("RM3.50", "RM 3.50");
    same("50-50", "fifty fifty");
    same("Dr. Tan", "doktor Tan", "ms");
  });

  test("Chinese characters, numbers and percent", () => {
    expect(keys(["二〇二六年"], "zh")).toEqual(["#2026", "年"]);
    expect(keys(["2026", "年"], "zh")).toEqual(["#2026", "年"]);
    expect(keys(["两千零二十六"], "zh")).toEqual(["#2026"]);
    expect(keys(["百分之四十二"], "zh")).toEqual(["<pct>", "#42"]);
    expect(keys(["42%"], "zh")).toEqual(["<pct>", "#42"]);
    expect(keys(["一万二千"], "zh")).toEqual(["#12000"]);
    expect(keys(["三点五"], "zh")).toEqual(["#3.5"]);
    expect(keys(["學習"], "zh")).toEqual(["学", "习"]);
  });

  test("similarity tolerates mishearings", () => {
    const there = first("there", "en");
    expect(MatchUnit.similarity(there, first("their", "en"))).toBeGreaterThanOrEqual(0.75);
    expect(MatchUnit.similarity(there, first("banana", "en"))).toBe(0);

    const shi = first("是", "zh");
    expect(MatchUnit.similarity(shi, first("事", "zh"))).toBe(0.9);
    expect(first("四", "zh").key).toBe("#4");
    expect(MatchUnit.similarity(first("知", "zh"), first("资", "zh"))).toBe(0.8);
  });
});

describe("Document", () => {
  const body = `# Opening
Good morning, judges. Today I want to tell you about a problem.

Every student has it.
Nobody talks about it.

## The fix
In 2026, forty two percent of us said so.`;

  test("structure", () => {
    const doc = new ScriptDocument(body, "en");
    expect(doc.sections.map((s) => s.title)).toEqual(["Opening", "The fix"]);
    expect(doc.paragraphs.length).toBe(3);
    expect(doc.sections[0]?.paragraphRange).toEqual({ lowerBound: 0, upperBound: 2 });
    expect(doc.sections[1]?.paragraphRange).toEqual({ lowerBound: 2, upperBound: 3 });
    expect(doc.sentences.map((s) => doc.textOfSentence(s.index))).toEqual([
      "Good morning, judges.",
      "Today I want to tell you about a problem.",
      "Every student has it.",
      "Nobody talks about it.",
      "In 2026, forty two percent of us said so.",
    ]);
    expect(doc.tokens[0]?.text).toBe("Good");
    expect(doc.tokens.every((t) => doc.text(t.utf16Range) === t.text)).toBe(true);
    expect(doc.paragraphs[1]?.sentenceRange).toEqual({ lowerBound: 2, upperBound: 4 });
  });

  test("units map back to tokens", () => {
    const doc = new ScriptDocument(body, "en");
    const forty = doc.tokens.find((t) => t.text === "forty");
    if (!forty) throw new Error("no forty");
    const two = doc.tokens[forty.index + 1];
    expect(forty.unitRange).toEqual(two?.unitRange);
    expect(doc.units[forty.unitRange.lowerBound]?.key).toBe("#42");
    expect(doc.units[forty.unitRange.lowerBound]?.sourceRange).toEqual({ lowerBound: forty.index, upperBound: forty.index + 2 });
    doc.units.forEach((unit, unitIndex) => {
      for (let t = unit.sourceRange.lowerBound; t < unit.sourceRange.upperBound; t++) {
        const tokenRange = doc.tokens[t]?.unitRange;
        if (!tokenRange) throw new Error("missing token");
        expect(contains(tokenRange, unitIndex) || overlaps(tokenRange, { lowerBound: 0, upperBound: doc.units.length })).toBe(true);
      }
    });
  });

  test("content words", () => {
    const doc = new ScriptDocument("The student wrote a speech.", "en");
    expect(doc.tokens.map((t) => t.isContentWord)).toEqual([false, true, true, false, true]);
  });

  test("revision changes with the text", () => {
    const a = new ScriptDocument("Hello there.", "en");
    const b = new ScriptDocument("Hello there!", "en");
    const c = new ScriptDocument("Hello there.", "en");
    expect(a.revision).not.toBe(b.revision);
    expect(a.revision).toBe(c.revision);
  });

  test("empty body", () => {
    const doc = new ScriptDocument("", "en");
    expect(doc.tokens).toEqual([]);
    expect(doc.sections.length).toBe(1);
  });

  test("Chinese document", () => {
    const doc = new ScriptDocument("各位评委好。今天我想谈谈百分之四十二的学生。", "zh");
    expect(doc.sentences.length).toBe(2);
    expect(doc.units.some((u) => u.key === "<pct>")).toBe(true);
    expect(doc.units.some((u) => u.key === "#42")).toBe(true);
  });
});

describe("Remap", () => {
  test("surviving tokens keep their place", () => {
    const map = TokenRemap.map(["good", "morning", "judges", "today"], ["good", "evening", "judges", "and", "today"]);
    expect(map).toEqual([0, undefined, 2, 4]);
  });
});
