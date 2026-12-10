// ScriptModel in real browser engines. Word, sentence and grapheme boundaries come from each engine's Intl.Segmenter
// and ICU data, so they are checked against the recorded fixtures here, not only in Node.
import { describe, expect, test } from "vitest";
import { Unitizer, type MatchUnit } from "../../src/ScriptModel/MatchUnit.ts";
import type { ScriptLanguage } from "../../src/ScriptModel/Script.ts";
import { ScriptDocument } from "../../src/ScriptModel/ScriptDocument.ts";

interface FixtureDocument {
  revision: string;
  sentences: { utf16Range: [number, number] }[];
  tokens: { text: string; utf16Range: [number, number]; isContentWord: boolean }[];
  units: { key: string; sound: string }[];
}
interface Fixtures {
  documents: { name: string; language: ScriptLanguage; body: string; document: FixtureDocument }[];
  unitizer: { language: ScriptLanguage; words: string[]; units: { key: string; sound: string }[] }[];
}

const loaded = import.meta.glob<Fixtures>("../../fixtures/script-model.json", { eager: true, import: "default" });
const fixtures = Object.values(loaded)[0];

/** Where the tagger and the word list disagree in the fixtures (token indices); see test/ScriptModel/Fixtures. */
const knownContentWordDifferences = new Set(["tokenizer-english-keeps-contractions-numbers-and-symbols#10", "one-word-sentences#6"]);

// Committed recorded output: a missing file must fail the run, not skip it.
test("the recorded fixtures are present", () => {
  expect(fixtures).toBeDefined();
});

describe("ScriptModel in this browser matches the recorded fixtures", () => {
  test("English and Malay documents: revision, sentences, tokens, content words and units", () => {
    for (const c of (fixtures?.documents ?? []).filter((d) => d.language !== "zh")) {
      const document = new ScriptDocument(c.body, c.language);
      expect(document.revision, c.name).toBe(c.document.revision);
      expect(document.sentences.map((s) => [s.utf16Range.lowerBound, s.utf16Range.upperBound]), c.name).toEqual(c.document.sentences.map((s) => s.utf16Range));
      expect(document.tokens.map((t) => [t.text, t.utf16Range.lowerBound, t.utf16Range.upperBound]), c.name).toEqual(c.document.tokens.map((t) => [t.text, ...t.utf16Range]));
      const known = (i: number): boolean => knownContentWordDifferences.has(`${c.name}#${i}`);
      expect(document.tokens.map((t, i) => (known(i) ? "skip" : t.isContentWord)), c.name).toEqual(c.document.tokens.map((t, i) => (known(i) ? "skip" : t.isContentWord)));
      expect(document.units.map((u) => `${u.key}/${u.sound}`), c.name).toEqual(c.document.units.map((u) => `${u.key}/${u.sound}`));
    }
  });

  test("Mandarin documents: sentences and match units (word boundaries may differ)", () => {
    for (const c of (fixtures?.documents ?? []).filter((d) => d.language === "zh")) {
      const document = new ScriptDocument(c.body, c.language);
      expect(document.sentences.map((s) => [s.utf16Range.lowerBound, s.utf16Range.upperBound]), c.name).toEqual(c.document.sentences.map((s) => s.utf16Range));
      expect(document.tokens.map((t) => t.text).join(""), c.name).toBe(c.document.tokens.map((t) => t.text).join(""));
      expect(document.units.map((u) => `${u.key}/${u.sound}`), c.name).toEqual(c.document.units.map((u) => `${u.key}/${u.sound}`));
    }
  });

  test("heard words become the same units", () => {
    for (const c of fixtures?.unitizer ?? []) {
      const units = Unitizer.units(c.words, c.language).map((u: MatchUnit) => `${u.key}/${u.sound}`);
      expect(units, c.words.join(" ")).toEqual(c.units.map((u) => `${u.key}/${u.sound}`));
    }
  });
});
