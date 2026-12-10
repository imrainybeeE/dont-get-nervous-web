// Compares ScriptModel with recorded output for the same input (web/fixtures/script-model.json).
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, test } from "vitest";
import { MatchUnit, Unitizer } from "../../src/ScriptModel/MatchUnit.ts";
import { ScriptRevision, type ScriptLanguage } from "../../src/ScriptModel/Script.ts";
import { ScriptDocument } from "../../src/ScriptModel/ScriptDocument.ts";
import { TokenRemap } from "../../src/ScriptModel/TokenRemap.ts";
import { setChineseWordSegmenter, WordTokenizer } from "../../src/ScriptModel/WordTokenizer.ts";
import type { Range } from "../../src/Support/Range.ts";
import { isIdeographic } from "../../src/Support/Text.ts";

type Pair = [number, number];
interface FixtureUnit { key: string; sound: string; kind: string; sourceRange: Pair; alternatives: FixtureUnit[] }
interface FixtureToken { index: number; text: string; utf16Range: Pair; sentence: number; paragraph: number; isContentWord: boolean; unitRange: Pair }
interface FixtureDocument {
  revision: string;
  sections: { index: number; title?: string; headingUTF16Range?: Pair; paragraphRange: Pair; tokenRange: Pair }[];
  paragraphs: { index: number; section: number; utf16Range: Pair; sentenceRange: Pair; tokenRange: Pair }[];
  sentences: { index: number; paragraph: number; utf16Range: Pair; tokenRange: Pair }[];
  tokens: FixtureToken[];
  units: FixtureUnit[];
  cues: Pair[];
  tokensAfterCues: number[];
}
interface Fixtures {
  documents: { name: string; language: ScriptLanguage; body: string; document: FixtureDocument }[];
  unitizer: { language: ScriptLanguage; words: string[]; units: FixtureUnit[] }[];
  similarity: { language: ScriptLanguage; a: string; b: string; value: number }[];
  tokenRemap: { old: string[]; new: string[]; map: (number | null)[] }[];
  revisions: { language: ScriptLanguage; body: string; revision: string }[];
  unicodeUnitizer: { language: ScriptLanguage; words: string[]; units: FixtureUnit[] }[];
  unicodeSimilarity: { language: ScriptLanguage; a: string; b: string; value: number }[];
  unicodeTokenizer: { language: ScriptLanguage; text: string; spans: { text: string; utf16Range: Pair }[]; units: FixtureUnit[] }[];
}

const path = new URL("../../fixtures/script-model.json", import.meta.url);
// Committed recorded output: a missing file must fail the run, not skip it.
const fixtures = JSON.parse(readFileSync(path, "utf8")) as Fixtures;

const pair = (r: Range): Pair => [r.lowerBound, r.upperBound];
const unit = (u: MatchUnit): FixtureUnit => ({ key: u.key, sound: u.sound, kind: u.kind, sourceRange: pair(u.sourceRange), alternatives: u.alternatives.map(unit) });

function summary(d: ScriptDocument): FixtureDocument {
  return {
    revision: d.revision,
    sections: d.sections.map((s) => ({
      index: s.index,
      ...(s.title !== undefined ? { title: s.title } : {}),
      ...(s.headingUTF16Range ? { headingUTF16Range: pair(s.headingUTF16Range) } : {}),
      paragraphRange: pair(s.paragraphRange),
      tokenRange: pair(s.tokenRange),
    })),
    paragraphs: d.paragraphs.map((p) => ({ index: p.index, section: p.section, utf16Range: pair(p.utf16Range), sentenceRange: pair(p.sentenceRange), tokenRange: pair(p.tokenRange) })),
    sentences: d.sentences.map((s) => ({ index: s.index, paragraph: s.paragraph, utf16Range: pair(s.utf16Range), tokenRange: pair(s.tokenRange) })),
    tokens: d.tokens.map((t) => ({ index: t.index, text: t.text, utf16Range: pair(t.utf16Range), sentence: t.sentence, paragraph: t.paragraph, isContentWord: t.isContentWord, unitRange: pair(t.unitRange) })),
    units: d.units.map(unit),
    cues: d.cues.map(pair),
    tokensAfterCues: [...d.tokensAfterCues].sort((a, b) => a - b),
  };
}

/** Plays back recorded Chinese word boundaries: each Han run is split into the recording's next tokens. */
function recordedSegmenter(document: FixtureDocument): (run: string) => string[] {
  const queue = document.tokens.map((t) => t.text).filter((text) => [...text].every((c) => isIdeographic(c)));
  return (run) => {
    const pieces: string[] = [];
    let joined = "";
    while (joined.length < run.length && queue.length > 0 && run.startsWith(joined + (queue[0] as string))) {
      const next = queue.shift() as string;
      pieces.push(next);
      joined += next;
    }
    return joined === run ? pieces : [...run];
  };
}

/** Where the engine knowingly differs from the recording, and why. Everything else must match exactly. */
const knownDifferences: { document: string; field: "contentWord"; token: number; why: string }[] = [
  {
    document: "tokenizer-english-keeps-contractions-numbers-and-symbols",
    field: "contentWord",
    token: 10,
    why: "The tagger reads the \"well\" of \"— well-known\" as an interjection after the dash; the word list only does that at the start of a sentence.",
  },
  {
    document: "one-word-sentences",
    field: "contentWord",
    token: 6,
    why: "The tagger reads \"Hello\" before a lowercase \". world\" as a noun; alone (\"Hello.\") it is an interjection, as the word list has it.",
  },
];

describe("ScriptModel matches the recorded fixtures", () => {
  afterEach(() => setChineseWordSegmenter(undefined));

  for (const c of fixtures.documents) {
    test(`document ${c.name}`, () => {
      if (c.language === "zh") setChineseWordSegmenter(recordedSegmenter(c.document));
      const mine = summary(new ScriptDocument(c.body, c.language));
      const recorded = structuredClone(c.document);
      for (const known of knownDifferences.filter((k) => k.document === c.name)) {
        const token = recorded.tokens[known.token];
        const ours = mine.tokens[known.token];
        expect(token && ours && token.text === ours.text && token.isContentWord !== ours.isContentWord, known.why).toBe(true);
        if (token && ours) ours.isContentWord = token.isContentWord;
      }
      expect(mine).toEqual(recorded);
    });
  }

  test("Intl.Segmenter changes only Mandarin word boundaries, never sentences or match units", () => {
    for (const c of (fixtures.documents).filter((d) => d.language === "zh")) {
      const mine = summary(new ScriptDocument(c.body, c.language));
      expect(mine.sentences.map((s) => s.utf16Range), c.name).toEqual(c.document.sentences.map((s) => s.utf16Range));
      expect(mine.tokens.map((t) => t.text).join(""), c.name).toBe(c.document.tokens.map((t) => t.text).join(""));
      const keysAndSounds = (units: FixtureUnit[]): string[] => units.map((u) => `${u.key}/${u.sound}`);
      expect(keysAndSounds(mine.units), c.name).toEqual(keysAndSounds(c.document.units));
    }
  });

  test("unitizer", () => {
    for (const c of fixtures.unitizer) expect(Unitizer.units(c.words, c.language).map(unit), c.words.join(" ")).toEqual(c.units);
  });

  // Han keys compare by canonical equivalence, even if the JSON preserves the original scalar.
  const canonicalHan = (u: FixtureUnit): FixtureUnit => ({
    ...u, key: u.kind === "han" ? u.key.normalize("NFC") : u.key,
    alternatives: u.alternatives.map(canonicalHan),
  });
  for (const c of fixtures.unicodeUnitizer) {
    test(`Unicode units ${JSON.stringify(c.words)}`, () => {
      expect(Unitizer.units(c.words, c.language).map(unit)).toEqual(c.units.map(canonicalHan));
    });
  }
  for (const c of fixtures.unicodeSimilarity) {
    test(`Unicode similarity ${c.a} / ${c.b}`, () => {
      const [a] = Unitizer.units([c.a], c.language);
      const [b] = Unitizer.units([c.b], c.language);
      expect(a && b && MatchUnit.similarity(a, b)).toBeCloseTo(c.value, 12);
    });
  }
  // ICU's dictionary keeps 我想 as one word where the recording splits it (README: Chinese word boundaries). Matching
  // works on characters, so only the variation selector's own span and the units must agree there.
  const dictionaryBoundaryDifferences = new Set(["我想學\u{FE00}"]);
  const selectorSpans = (spans: { text: string; utf16Range: Pair }[]) =>
    spans.filter((s) => /^[︀-️\u{E0100}-\u{E01EF}]$/u.test(s.text));
  for (const c of fixtures.unicodeTokenizer) {
    test(`Unicode tokenizer ${JSON.stringify(c.text)}`, () => {
      const spans = WordTokenizer.words(c.text, c.language);
      const mine = spans.map((s) => ({ text: s.text, utf16Range: pair(s.utf16Range) }));
      const units = Unitizer.units(spans.map((s) => s.text), c.language).map(unit);
      if (dictionaryBoundaryDifferences.has(c.text)) {
        // Units point at word indices, which shift with the word list; their keys and sounds must still agree.
        const sounds = (list: FixtureUnit[]) => list.map((u) => `${u.key}/${u.sound}`);
        expect(mine).not.toEqual(c.spans);
        expect(selectorSpans(mine)).toEqual(selectorSpans(c.spans));
        expect(sounds(units)).toEqual(sounds(c.units.map(canonicalHan)));
      } else {
        expect(mine).toEqual(c.spans);
        expect(units).toEqual(c.units.map(canonicalHan));
      }
    });
  }

  test("similarity", () => {
    for (const c of fixtures.similarity) {
      const a = Unitizer.units([c.a], c.language)[0] as MatchUnit;
      const b = Unitizer.units([c.b], c.language)[0] as MatchUnit;
      expect(MatchUnit.similarity(a, b), `${c.a} / ${c.b}`).toBeCloseTo(c.value, 12);
    }
  });

  test("token remap picks the same diff", () => {
    for (const c of fixtures.tokenRemap) expect(TokenRemap.map(c.old, c.new).map((x) => x ?? null)).toEqual(c.map);
  });

  test("revisions", () => {
    for (const c of fixtures.revisions) expect(ScriptRevision.make(c.body, c.language)).toBe(c.revision);
  });
});

test("Chinese mixed take matches the recorded alignment and full report at native browser boundaries", async () => {
  const { TakeDetail, TakeReport, ReportBuilder } = await import("../../src/RehearsalAnalysis/index.ts");
  const fixture = JSON.parse(readFileSync(new URL("../../fixtures/take-alignment.json", import.meta.url), "utf8"));
  setChineseWordSegmenter(undefined);
  const document = new ScriptDocument(fixture.body, "zh");
  const take = TakeDetail.decode(fixture.take);
  expect(take.tokenTexts).not.toEqual(document.tokens.map(t => t.text));
  expect(document.tokens.map(t => t.text)).toEqual(fixture.webWords);
  expect(take.outcomes).toContain("missed");
  expect(take.hints.length).toBeGreaterThan(0);
  expect(take.events.map(e => e.kind)).toEqual(expect.arrayContaining(["skip", "restart"]));
  expect(take.drillPasses?.length).toBeGreaterThan(0);
  expect(TakeDetail.encode(TakeDetail.aligned(take, document))).toEqual(fixture.aligned);
  expect(TakeReport.encode(ReportBuilder.report(take, document))).toEqual(fixture.report);
});
