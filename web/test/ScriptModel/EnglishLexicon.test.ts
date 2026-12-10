import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { ScriptDocument } from "../../src/ScriptModel/ScriptDocument.ts";

interface Row {
  sentence: string;
  words: string[];
  flags: boolean[];
  source: string;
}

const rows = JSON.parse(readFileSync(new URL("../../fixtures/english-lexicon.json", import.meta.url), "utf8")) as Row[];

// Each exception names the exact differing token and direction (engine -> recorded).
// The test also fails if an exception stops being needed or changes direction.
const knownDifferences = new Map<string, readonly string[]>([
  // The tagger reads the first part of the hyphenated adjective after the dash as an interjection.
  ["Don't panic: 42% of us paid $5, RM5 or 1,000.50 — well-known “facts”.", ["10:well-known 1->0"]],
  // The lowercase continuation after a period changes the tagger's reading of Hello to a noun; punctuation is unavailable.
  ["Hello. world.", ["0:Hello 0->1"]],
  // The tagger classifies this locative as closed, unlike many other sentence-final locative uses.
  ["Put the box there.", ["3:there 1->0"]],
  // The tagger reads this standalone possessive as content; the lexicon treats possessive pronouns as closed.
  ["Your voice matters as much as mine.", ["6:mine 0->1"]],
  // The tagger reads before as content despite the following noun phrase; the lexicon reads it as a preposition.
  ["I had never spoken before such a large audience.", ["4:before 0->1"]],
  // The tagger tags the superlative adverb as closed in this context but not ordinary quantifier uses.
  ["What matters most is how we respond.", ["2:most 1->0"]],
]);

test("English content flags agree with the recorded flags", () => {
  let sentences = 0;
  let tokens = 0;
  let correct = 0;
  const encountered = new Set<string>();
  const unexpected: string[] = [];
  for (const row of rows) {
    // Hold the recorded sentence and word boundaries constant to isolate lexical classification.
    // Fixtures.test.ts checks the full document parsing pipeline separately.
    const flags = ScriptDocument.contentFlags(row.words.map((text) => ({
      text, utf16Range: { lowerBound: 0, upperBound: text.length },
    })), "en");
    const mismatches = row.words.flatMap((word, i) => flags[i] === row.flags[i] ? [] :
      [`${i}:${word} ${Number(flags[i])}->${Number(row.flags[i])}`]);
    tokens += row.words.length;
    correct += row.words.length - mismatches.length;
    if (!mismatches.length) sentences++;
    const known = knownDifferences.get(row.sentence) ?? [];
    if (knownDifferences.has(row.sentence)) encountered.add(row.sentence);
    if (JSON.stringify(mismatches) !== JSON.stringify(known)) {
      unexpected.push(`${row.source}: ${row.sentence} | expected [${known.join(", ")}], got [${mismatches.join(", ")}]`);
    }
  }
  console.log(`Tagger agreement: ${sentences}/${rows.length} sentences (${(100 * sentences / rows.length).toFixed(2)}%); ${correct}/${tokens} tokens (${(100 * correct / tokens).toFixed(2)}%)`);
  expect(rows.filter((row) => row.source === "authored").length).toBeGreaterThanOrEqual(600);
  expect(unexpected).toEqual([]);
  expect([...encountered].sort()).toEqual([...knownDifferences.keys()].sort());
});
