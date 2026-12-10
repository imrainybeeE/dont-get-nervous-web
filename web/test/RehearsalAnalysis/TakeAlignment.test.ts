import { expect, test } from "vitest";
import { HintLevel } from "../../src/Memorise/index.ts";
import { ReportBuilder, TakeDetail, TakeMode } from "../../src/RehearsalAnalysis/index.ts";
import { ScriptDocument } from "../../src/ScriptModel/index.ts";
import { HeardWord, TokenStatus } from "../../src/ScriptTracking/index.ts";
import { range } from "../../src/Support/Range.ts";
import { StoredCoachToolbox } from "../../src/Storage/StoredCoachToolbox.ts";
import { newUUID } from "../../src/Support/UUID.ts";

function take(texts: string[], document: ScriptDocument): TakeDetail {
  return TakeDetail.make({
    scriptID: newUUID(), revision: document.revision, mode: TakeMode.fullRun, startedAt: new Date(0), duration: 10,
    statuses: texts.map((_, i) => i === 1 ? TokenStatus.skipped : TokenStatus.correct),
    visibility: texts.map((_, i) => i === 1 ? "shown" : "hidden"),
    outcomes: texts.map((_, i) => i === 1 ? "missed" : "clean"),
    tokenTimes: texts.map((_, i) => i + 1),
    heardWords: [], extraWords: [], events: [], hints: [], tokenTexts: texts,
  });
}

test("split and indices", () => {
  const document = new ScriptDocument("各位评委好。", "zh");
  const words = document.tokens.map(t => t.text);
  expect(words.length).toBeGreaterThanOrEqual(2);
  const stored = [words[0]! + words[1]!, ...words.slice(2)];
  const source = take(stored, document);
  source.mode = TakeMode.drill(range(0, 1), 2);
  source.events = [{ kind: "restart", fromToken: stored.length, toToken: 0, at: 2 }, { kind: "skip", tokens: range(0, 1), at: 3 }, { kind: "reachedEnd", at: 4 }];
  source.extraWords = [{ word: HeardWord.make("um"), afterToken: 0, isFiller: true }];
  source.hints = [{ tokenIndex: 0, level: HintLevel.initial, at: 1, manual: true }];
  source.drillPasses = [{ start: 0, end: 4, clean: true }];
  const aligned = TakeDetail.aligned(source, document);
  expect(aligned.tokenTexts).toEqual(words);
  expect(aligned.statuses).toEqual([TokenStatus.correct, TokenStatus.correct, ...source.statuses.slice(1)]);
  expect(aligned.visibility).toEqual(["hidden", "hidden", ...source.visibility.slice(1)]);
  expect(aligned.outcomes).toEqual(["clean", "clean", ...source.outcomes.slice(1)]);
  expect(aligned.tokenTimes).toEqual([1, 1, ...source.tokenTimes.slice(1)]);
  expect(aligned.mode).toEqual(TakeMode.drill(range(0, 2), 2));
  expect(aligned.events).toEqual([{ kind: "restart", fromToken: words.length, toToken: 0, at: 2 }, { kind: "skip", tokens: range(0, 2), at: 3 }, { kind: "reachedEnd", at: 4 }]);
  expect(aligned.extraWords).toEqual(source.extraWords);
  expect(aligned.hints).toEqual(source.hints);
  expect(aligned.drillPasses).toEqual(source.drillPasses);
  expect(TakeDetail.aligned(aligned, document)).toBe(aligned);
  const report = ReportBuilder.report(source, document);
  expect(report.fromMemory).toBe(1);
  expect(report.reached).toBe(1);
});

test("merge and indices", () => {
  const document = new ScriptDocument("各位评委好。", "zh");
  const words = document.tokens.map(t => t.text);
  const i = words.findIndex(w => [...w].length > 1);
  expect(i).toBeGreaterThanOrEqual(0);
  const parts = [...words[i]!];
  const stored = [...words.slice(0, i), ...parts, ...words.slice(i + 1)];
  const source = take(stored, document);
  source.statuses[i] = TokenStatus.correct;
  source.outcomes[i] = "clean";
  source.visibility[i] = "hidden";
  source.statuses[i + 1] = TokenStatus.skipped;
  source.outcomes[i + 1] = "missed";
  source.visibility[i + 1] = "shown";
  source.mode = TakeMode.drill(range(i + 1, i + 2), 1);
  source.events = [{ kind: "restart", fromToken: i + 1, toToken: i, at: 2 }, { kind: "skip", tokens: range(i + 1, i + 2), at: 3 }];
  source.extraWords = [{ word: HeardWord.make("um"), afterToken: i + 1, isFiller: true }];
  source.hints = [{ tokenIndex: i + 1, level: HintLevel.full, at: 1, manual: true }];
  const aligned = TakeDetail.aligned(source, document);
  expect(aligned.tokenTexts).toEqual(words);
  expect(aligned.statuses[i]).toEqual(TokenStatus.skipped);
  expect(aligned.outcomes[i]).toBe("missed");
  expect(aligned.visibility[i]).toBe("shown");
  expect(aligned.tokenTimes[i]).toBe(source.tokenTimes[i + 1]);
  expect(aligned.mode).toEqual(TakeMode.drill(range(i, i + 1), 1));
  expect(aligned.events).toEqual([{ kind: "restart", fromToken: i, toToken: i, at: 2 }, { kind: "skip", tokens: range(i, i + 1), at: 3 }]);
  expect(aligned.extraWords[0]?.afterToken).toBe(i);
  expect(aligned.hints[0]?.tokenIndex).toBe(i);
});

test("mixed crossing boundaries", () => {
  const document = new ScriptDocument("各位评委好。", "zh");
  const words = document.tokens.map(t => t.text);
  const i = words.findIndex((w, j) => [...w].length > 1 && j + 1 < words.length);
  expect(i).toBeGreaterThanOrEqual(0);
  const parts = [...words[i]!];
  const stored = [...words.slice(0, i), parts[0]!, parts.slice(1).join("") + words[i + 1]!, ...words.slice(i + 2)];
  const source = take(stored, document);
  source.statuses[i] = TokenStatus.correct;
  source.outcomes[i] = "clean";
  source.visibility[i] = "hidden";
  source.statuses[i + 1] = TokenStatus.skipped;
  source.outcomes[i + 1] = "missed";
  source.visibility[i + 1] = "shown";
  source.mode = TakeMode.drill(range(i + 1, i + 2), 1);
  source.events = [{ kind: "skip", tokens: range(i + 1, i + 2), at: 3 }];
  const aligned = TakeDetail.aligned(source, document);
  expect(aligned.outcomes.slice(i, i + 2)).toEqual(["missed", "missed"]);
  expect(aligned.statuses.slice(i, i + 2)).toEqual([TokenStatus.skipped, TokenStatus.skipped]);
  expect(aligned.visibility.slice(i, i + 2)).toEqual(["shown", "shown"]);
  expect(aligned.tokenTimes.slice(i, i + 2)).toEqual([source.tokenTimes[i + 1], source.tokenTimes[i + 1]]);
  expect(aligned.mode).toEqual(TakeMode.drill(range(i, i + 2), 1));
  expect(aligned.events).toEqual([{ kind: "skip", tokens: range(i, i + 2), at: 3 }]);
});

test("shifted and fallback and legacy", () => {
  const document = new ScriptDocument("# two\none two (three) three", "en");
  expect(document.tokens.map(t => t.text)).toEqual(["one", "two", "three"]);
  const source = take(["two", "three"], document);
  source.hints = [{ tokenIndex: 1, level: HintLevel.full, at: 1, manual: true }];
  const shifted = TakeDetail.aligned(source, document);
  expect(shifted.statuses).toEqual([TokenStatus.pending, TokenStatus.correct, TokenStatus.skipped]);
  expect(shifted.visibility).toEqual(["shown", "hidden", "shown"]);
  expect(shifted.outcomes).toEqual(["notReached", "clean", "missed"]);
  expect(shifted.tokenTimes).toEqual([undefined, 1, 2]);
  expect(shifted.hints[0]?.tokenIndex).toBe(2);
  const fallback = TakeDetail.aligned(take(["one", "removed", "three"], document), document);
  expect(fallback.statuses).toEqual([TokenStatus.correct, TokenStatus.pending, TokenStatus.correct]);
  expect(fallback.tokenTimes).toEqual([1, undefined, 3]);
  delete source.tokenTexts;
  expect(TakeDetail.aligned(source, document)).toBe(source);
  expect(TakeDetail.encode(source)).not.toHaveProperty("tokenTexts");
  expect(TakeDetail.encode(TakeDetail.decode(TakeDetail.encode(source)))).toEqual(TakeDetail.encode(source));
});

test("aligned coach summary uses local words", () => {
  const document = new ScriptDocument("One two.\n\nThree.", "en");
  const source = take(["One", "Three"], document);
  const report = ReportBuilder.report(source, document);
  const summary = StoredCoachToolbox.summary(source, report, document);
  expect(summary.paragraphAccuracy).toEqual({ 0: 100, 1: 0 });
  expect(summary.missedWords).toEqual(["Three"]);
});
