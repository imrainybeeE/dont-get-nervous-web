import { expect, test } from "vitest";
import { TokenMastery } from "../../src/Memorise/index.ts";
import { ScriptDocument } from "../../src/ScriptModel/index.ts";
import { setChineseWordSegmenter } from "../../src/ScriptModel/WordTokenizer.ts";
import { StoredMastery } from "../../src/Storage/Values.ts";

test("mastery across Chinese boundaries", () => {
  const document = new ScriptDocument("各位评委好。", "zh");
  const words = document.tokens.map(t => t.text);
  const i = words.findIndex(w => [...w].length > 1);
  expect(i).toBeGreaterThanOrEqual(0);
  const parts = [...words[i]!];
  const split = [...words.slice(0, i), ...parts, ...words.slice(i + 1)];
  const tokens = split.map(() => TokenMastery.make({ cleanStreak: 3, cleanTotal: 3 }));
  tokens[i + 1] = TokenMastery.make({ cleanStreak: 2, cleanTotal: 2, missTotal: 1, lastOutcome: "missed" });
  const stored = { snapshot: { revision: document.revision, tokens, rounds: 3 }, tokenTexts: split };
  const merged = StoredMastery.snapshotFor(stored, document)!;
  expect(merged.tokens[i]).toEqual(tokens[i + 1]);
  expect(merged.tokens.map(t => t.cleanStreak)).toEqual(words.map((_, j) => j === i ? 2 : 3));
  expect(merged.rounds).toBe(3);
  try {
    setChineseWordSegmenter(() => split);
    const alternate = new ScriptDocument(document.body, "zh");
    const expanded = StoredMastery.snapshotFor({ snapshot: merged, tokenTexts: words }, alternate)!;
    expect(expanded.tokens.map(t => t.cleanStreak)).toEqual(split.map((_, j) => j >= i && j < i + parts.length ? 2 : 3));
    expect(StoredMastery.snapshotFor({ snapshot: expanded, tokenTexts: split }, document)).toEqual(merged);
  } finally {
    setChineseWordSegmenter(undefined);
  }
  const edited = new ScriptDocument(document.body + "谢谢。", "zh");
  const editedSnapshot = StoredMastery.snapshotFor({ snapshot: merged, tokenTexts: words }, edited)!;
  expect(editedSnapshot.tokens.slice(0, words.length)).toEqual(merged.tokens);
  expect(editedSnapshot.tokens.slice(words.length).every(t => t.cleanStreak === 0)).toBe(true);
});
