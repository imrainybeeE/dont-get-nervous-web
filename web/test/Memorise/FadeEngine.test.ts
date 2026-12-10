import { describe, expect, test } from "vitest";
import { FadeEngine, FadeSettings, HintLevel, MasterySnapshot, TokenMastery, type TokenOutcome, type Visibility } from "../../src/Memorise/index.ts";
import { ScriptDocument } from "../../src/ScriptModel/index.ts";
import { TokenStatus } from "../../src/ScriptTracking/index.ts";
import { range } from "../../src/Support/Range.ts";

function mastery(document: ScriptDocument, streaks: number[]): MasterySnapshot {
  return MasterySnapshot.make({ revision: document.revision, tokens: streaks.map((cleanStreak) => TokenMastery.make({ cleanStreak })) });
}

describe("FadeVisibility", () => {
  // "Hello" "brave" "judges" | "We" "built" "a" "coach"
  const document = new ScriptDocument("Hello brave judges. We built a coach.", "en");

  test("document shape", () => {
    expect(document.tokens.map((token) => token.text)).toEqual(["Hello", "brave", "judges", "We", "built", "a", "coach"]);
    expect(document.sentences.map((sentence) => sentence.tokenRange)).toEqual([range(0, 3), range(3, 7)]);
  });

  test("first letters then blank", () => {
    const settings = FadeSettings.make({ style: "firstLettersThenBlank", cleanRoundsToInitial: 1, cleanRoundsToHidden: 2 });
    const result = FadeEngine.visibility(document, mastery(document, [0, 1, 2, 3, 0, 1, 2]), settings);
    expect(result).toEqual(["shown", "initial", "hidden", "hidden", "shown", "initial", "hidden"]);
  });

  test("words vanish has no first letter step", () => {
    const settings = FadeSettings.make({ style: "wordsVanish", cleanRoundsToInitial: 1, cleanRoundsToHidden: 2 });
    const result = FadeEngine.visibility(document, mastery(document, [0, 1, 2, 3, 0, 1, 2]), settings);
    expect(result).toEqual(["shown", "shown", "hidden", "hidden", "shown", "shown", "hidden"]);
  });

  test("key words last gives content words an extra round", () => {
    const document = new ScriptDocument("The cat sleeps.", "en");
    expect(document.tokens.map((token) => token.isContentWord)).toEqual([false, true, true]);
    const settings = FadeSettings.make({ style: "keyWordsLast" });
    const look = (streak: number) => FadeEngine.visibility(document, mastery(document, [streak, streak, streak]), settings);
    expect(look(0)).toEqual(["shown", "shown", "shown"]);
    expect(look(1)).toEqual(["initial", "shown", "shown"]);
    expect(look(2)).toEqual(["hidden", "initial", "initial"]);
    expect(look(3)).toEqual(["hidden", "hidden", "hidden"]);
  });

  test("whole lines fade together at the weakest word", () => {
    const settings = FadeSettings.make({ style: "wholeLines" });
    expect(FadeEngine.visibility(document, mastery(document, [2, 3, 2, 2, 2, 1, 5]), settings))
      .toEqual(["hidden", "hidden", "hidden", "initial", "initial", "initial", "initial"]);
    expect(FadeEngine.visibility(document, mastery(document, [2, 0, 2, 1, 1, 1, 1]), settings))
      .toEqual(["shown", "shown", "shown", "initial", "initial", "initial", "initial"]);
  });

  test("keep sentence starts holds the first word until the rest is hidden", () => {
    const settings = FadeSettings.make({ keepSentenceStarts: true });
    const result = FadeEngine.visibility(document, mastery(document, [2, 2, 2, 2, 2, 1, 2]), settings);
    expect(result).toEqual(["hidden", "hidden", "hidden", "shown", "hidden", "initial", "hidden"]);
  });

  test("mastery from another revision counts as fresh", () => {
    const other = new ScriptDocument("Something else entirely here now.", "en");
    const stale = mastery(other, Array<number>(7).fill(5));
    expect(FadeEngine.visibility(document, stale, FadeSettings.default)).toEqual(Array<Visibility>(7).fill("shown"));
  });

  test("memorised is the share hidden", () => {
    const value = FadeEngine.memorised(document, mastery(document, [2, 2, 1, 0, 2, 0, 0]), FadeSettings.default);
    expect(value).toBe(3.0 / 7.0);
  });

  test("mastery follows words across an edit", () => {
    const edited = new ScriptDocument("Hello very brave judges. We built a coach.", "en");
    const before = { ...mastery(document, [2, 1, 2, 0, 0, 0, 0]), rounds: 4 };
    const after = MasterySnapshot.migrated(before, document, edited);
    expect(after.revision).toBe(edited.revision);
    expect(after.rounds).toBe(4);
    expect(after.tokens.map((token) => token.cleanStreak)).toEqual([2, 0, 1, 2, 0, 0, 0, 0]);
    expect(FadeEngine.visibility(edited, after, FadeSettings.default))
      .toEqual(["hidden", "shown", "initial", "hidden", "shown", "shown", "shown", "shown"]);
  });
});

describe("FadeOutcome", () => {
  test("grades every status", () => {
    const { correct, approximate, unclear, substituted, skipped, pending } = TokenStatus;
    const statuses = [correct, approximate, correct, correct, unclear, substituted("x"), skipped, pending, correct];
    const hints = [
      { tokenIndex: 2, level: HintLevel.initial, at: 1, manual: false },
      { tokenIndex: 3, level: HintLevel.initial, at: 1, manual: false },
      { tokenIndex: 3, level: HintLevel.full, at: 4, manual: false },
      { tokenIndex: 4, level: HintLevel.full, at: 5, manual: true },
    ];
    const outcomes = FadeEngine.outcomes(statuses, hints, 8);
    expect(outcomes).toEqual(["clean", "clean", "hintedInitial", "hintedFull", "unclear", "missed", "missed", "missed", "notReached"]);
  });
});

describe("FadeMasteryUpdate", () => {
  const document = new ScriptDocument("Hello brave judges. We built a coach.", "en");
  const outcomes: TokenOutcome[] = ["clean", "hintedInitial", "hintedFull", "missed", "unclear", "notReached", "missed"];
  // Shown, initial, hidden, hidden, hidden, hidden, initial under the default thresholds (1 and 2).
  const start = () => MasterySnapshot.make({
    revision: document.revision,
    tokens: [0, 1, 2, 3, 2, 2, 1].map((streak) => TokenMastery.make({ cleanStreak: streak, cleanTotal: streak })),
    rounds: 3,
  });

  test("show again resets streaks", () => {
    const result = FadeEngine.applying(outcomes, start(), document, FadeSettings.make({ onMiss: "showAgain" }));
    expect(result.tokens.map((token) => token.cleanStreak)).toEqual([1, 0, 0, 0, 2, 2, 0]);
    expect(result.tokens.map((token) => token.cleanTotal)).toEqual([1, 1, 2, 3, 2, 2, 1]);
    expect(result.tokens.map((token) => token.hintTotal)).toEqual([0, 1, 1, 0, 0, 0, 0]);
    expect(result.tokens.map((token) => token.missTotal)).toEqual([0, 0, 0, 1, 0, 0, 1]);
    expect(result.tokens.map((token) => token.lastOutcome)).toEqual(["clean", "hintedInitial", "hintedFull", "missed", "unclear", undefined, "missed"]);
    expect(result.rounds).toBe(4);
  });

  test("step back moves one level", () => {
    const result = FadeEngine.applying(outcomes, start(), document, FadeSettings.make({ onMiss: "stepBack" }));
    // initial → 0, hidden → cleanRoundsToInitial (1), hidden → 1, initial → 0.
    expect(result.tokens.map((token) => token.cleanStreak)).toEqual([1, 0, 1, 1, 2, 2, 0]);
    const visibility = FadeEngine.visibility(document, result, FadeSettings.make({ onMiss: "stepBack" }));
    expect(visibility).toEqual(["initial", "shown", "initial", "initial", "hidden", "hidden", "shown"]);
  });

  test("step back respects key words last thresholds", () => {
    const document = new ScriptDocument("The cat sleeps.", "en");
    expect(document.tokens.map((token) => token.isContentWord)).toEqual([false, true, true]);
    const settings = FadeSettings.make({ style: "keyWordsLast", onMiss: "stepBack" });
    const start = mastery(document, [3, 3, 2]);
    const result = FadeEngine.applying(["missed", "missed", "missed"], start, document, settings);
    expect(result.tokens.map((token) => token.cleanStreak)).toEqual([1, 2, 0]);
    expect(FadeEngine.visibility(document, result, settings)).toEqual(["initial", "initial", "shown"]);
  });
});
