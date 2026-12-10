import { describe, expect, test } from "vitest";
import { HintLevel, type TokenOutcome, type Visibility } from "../../src/Memorise/index.ts";
import { ReportBuilder, TakeDetail, TakeMode } from "../../src/RehearsalAnalysis/index.ts";
import { ScriptDocument } from "../../src/ScriptModel/index.ts";
import { HeardWord, TokenStatus } from "../../src/ScriptTracking/index.ts";
import { range } from "../../src/Support/Range.ts";
import { newUUID } from "../../src/Support/UUID.ts";

function approx(actual: number | undefined, expected: number, tolerance = 1e-9): boolean {
  return actual !== undefined && Math.abs(actual - expected) < tolerance;
}

/** Sentences: 0 = tokens [0, 3), 1 = [3, 7), 2 = [7, 10). Paragraphs: 0 = [0, 7), 1 = [7, 10). */
const sampleDocument = new ScriptDocument("Hello brave judges. We built a coach.\n\nIt listens closely.", "en");
const { correct, approximate, substituted, skipped, unclear, pending } = TokenStatus;

/** Every number in `ReportBuilder` is worked out by hand from this take. */
function sampleTake(mode = TakeMode.timed(20)): TakeDetail {
  return TakeDetail.make({
    scriptID: newUUID(), revision: sampleDocument.revision, mode, startedAt: new Date(0), duration: 25,
    statuses: [correct, correct, approximate, correct, substituted("build"), skipped, correct, unclear, correct, pending],
    visibility: ["shown", "initial", "hidden", "shown", "hidden", "initial", "hidden", "hidden", "initial", "hidden"],
    outcomes: ["clean", "clean", "hintedFull", "clean", "missed", "missed", "hintedInitial", "unclear", "hintedFull", "notReached"],
    tokenTimes: [1.0, 1.5, 9.0, 13.0, 13.5, undefined, 17.0, 21.5, 22.0, undefined],
    heardWords: [],
    extraWords: [
      { word: HeardWord.make("Um"), afterToken: 1, isFiller: true },
      { word: HeardWord.make("um"), afterToken: 6, isFiller: true },
      { word: HeardWord.make("like"), afterToken: 7, isFiller: true },
      { word: HeardWord.make("really"), afterToken: 7, isFiller: false },
    ],
    events: [{ kind: "restart", fromToken: 4, toToken: 3, at: 14 }, { kind: "skip", tokens: range(5, 6), at: 15 }],
    hints: [
      { tokenIndex: 2, level: HintLevel.initial, at: 4.5, manual: false },
      { tokenIndex: 2, level: HintLevel.full, at: 7.5, manual: false },
      { tokenIndex: 6, level: HintLevel.initial, at: 16, manual: true },
      { tokenIndex: 8, level: HintLevel.full, at: 21.8, manual: true },
    ],
  });
}

describe("ReportBuilder", () => {
  const report = ReportBuilder.report(sampleTake(), sampleDocument);

  test("document shape", () => {
    expect(sampleDocument.tokens.map((token) => token.text)).toEqual(["Hello", "brave", "judges", "We", "built", "a", "coach", "It", "listens", "closely"]);
    expect(sampleDocument.sentences.map((sentence) => sentence.tokenRange)).toEqual([range(0, 3), range(3, 7), range(7, 10)]);
    expect(sampleDocument.paragraphs.map((paragraph) => paragraph.tokenRange)).toEqual([range(0, 7), range(7, 10)]);
  });

  test("headline numbers", () => {
    // Last non-pending token is 8, so 9 of 10 reached.
    expect(report.reached).toBe(0.9);
    // Said among the 9 reached: 0, 1, 2, 3, 6, 7 (unclear counts as said), 8.
    expect(report.accuracy).toBe(7.0 / 9.0);
    // Not shown at the start and clean or first-letter hinted: token 1 (clean) and token 6 (hintedInitial),
    // out of the 9 tokens left after dropping token 7, which the recogniser was unsure of.
    expect(report.fromMemory).toBe(2.0 / 9.0);
    expect(report.duration).toBe(25);
    expect(report.targetDelta).toBe(5);
    expect(report.restarts).toBe(1);
    expect(report.skips).toBe(1);
    expect(report.hintsUsed).toBe(4);
    expect(report.fillers).toEqual({ um: 2, like: 1 });
  });

  test("pace is said words per minute between first and last word", () => {
    // 7 said words between 1.0 s and 22.0 s: 7 / (21 / 60) = 20.
    expect(approx(report.pace, 20)).toBe(true);
  });

  test("paragraph stats", () => {
    expect(report.paragraphs).toHaveLength(2);
    const first = report.paragraphs[0]!;
    // 5 said words (0, 1, 2, 3, 6) between 1.0 s and 17.0 s: 5 / (16 / 60) = 18.75.
    expect(first.duration).toBe(16);
    expect(approx(first.pace, 18.75)).toBe(true);
    expect(first.errors).toBe(2);
    expect(first.hints).toBe(3);
    expect(first.restarts).toBe(1);
    const second = report.paragraphs[1]!;
    // 2 said words between 21.5 s and 22.0 s: 2 / (0.5 / 60) = 240.
    expect(second.duration).toBe(0.5);
    expect(approx(second.pace, 240)).toBe(true);
    expect(second.errors).toBe(0);
    expect(second.hints).toBe(1);
    expect(second.restarts).toBe(0);
  });

  test("long pauses", () => {
    // Gaps minus 0.4 s, skipping token 5 (no time):
    // 1→2: 7.5 − 0.4 = 7.1 mid-sentence; 2→3: 4.0 − 0.4 = 3.6 at a sentence end;
    // 4→6: 3.5 − 0.4 = 3.1 mid-sentence; 6→7: 4.5 − 0.4 = 4.1 at a sentence end. The rest are 0.1.
    expect(report.longPauses.map((pause) => pause.afterToken)).toEqual([1, 2, 4, 6]);
    expect(report.longPauses.map((pause) => pause.atSentenceEnd)).toEqual([false, true, false, true]);
    for (const [index, seconds] of [7.1, 3.6, 3.1, 4.1].entries()) {
      expect(approx(report.longPauses[index]?.seconds, seconds)).toBe(true);
    }
  });

  test("pause thresholds depend on sentence ends", () => {
    const take = sampleTake();
    // 1→2: 2.0 − 0.4 = 1.6 mid-sentence (reported); 2→3: 3.3 − 0.4 = 2.9 at a sentence end (not reported).
    take.tokenTimes = [1.0, 1.5, 3.5, 6.8, 7.1, undefined, 7.5, 7.9, 8.3, undefined];
    const pauses = ReportBuilder.report(take, sampleDocument).longPauses;
    expect(pauses.map((pause) => pause.afterToken)).toEqual([1]);
  });

  test("trouble spots", () => {
    // Sentence 1: 2 missed × 3 + 1 first-letter hint + 1 restart × 2 = 9.
    // Sentence 0: first-letter hint 1 + full hint 2 = 3. Sentence 2: full hint 2.
    expect(report.troubleSpots).toEqual([
      { sentence: 1, score: 9, missedWords: 2, hints: 1, restarts: 1 },
      { sentence: 0, score: 3, missedWords: 0, hints: 2, restarts: 0 },
      { sentence: 2, score: 2, missedWords: 0, hints: 1, restarts: 0 },
    ]);
  });

  test("trouble spots keep the worst five", () => {
    const body = ["one", "two", "three", "four", "five", "six", "seven"].map((word) => `Line ${word}.`).join(" ");
    const document = new ScriptDocument(body, "en");
    expect(document.sentences.length === 7 && document.tokens.length === 14).toBe(true);
    // Sentence 0 has no missed words, sentence 1 one, sentences 2–6 two each: scores 0, 3, 6, 6, 6, 6, 6.
    const outcomes = Array<TokenOutcome>(14).fill("clean");
    outcomes[3] = "missed";
    for (let index = 4; index < 14; index++) outcomes[index] = "missed";
    const take = TakeDetail.make({
      scriptID: newUUID(), revision: document.revision, mode: TakeMode.fullRun, startedAt: new Date(), duration: 10,
      statuses: Array<TokenStatus>(14).fill(correct), visibility: Array<Visibility>(14).fill("shown"),
      outcomes, tokenTimes: Array<undefined>(14).fill(undefined), heardWords: [], extraWords: [], events: [], hints: [],
    });
    const spots = ReportBuilder.report(take, document).troubleSpots;
    // Ties go to the earlier sentence, so sentence 1 (score 3) is the one left out.
    expect(spots.map((spot) => spot.sentence)).toEqual([2, 3, 4, 5, 6]);
  });

  test("full runs have no target delta", () => {
    expect(ReportBuilder.report(sampleTake(TakeMode.fullRun), sampleDocument).targetDelta).toBeUndefined();
  });

  test("Mandarin pace counts characters", () => {
    const document = new ScriptDocument("我们喜欢学习。", "zh");
    const count = document.tokens.length;
    expect(count).toBeGreaterThanOrEqual(2);
    const times = Array<number | undefined>(count).fill(1);
    times[0] = 0;
    times[count - 1] = 3;
    const take = TakeDetail.make({
      scriptID: newUUID(), revision: document.revision, mode: TakeMode.fullRun, startedAt: new Date(), duration: 3,
      statuses: Array<TokenStatus>(count).fill(correct), visibility: Array<Visibility>(count).fill("shown"),
      outcomes: Array<TokenOutcome>(count).fill("clean"), tokenTimes: times, heardWords: [], extraWords: [], events: [], hints: [],
    });
    // Six characters in three seconds: 120 per minute, however the sentence is split into words.
    expect(approx(ReportBuilder.report(take, document).pace, 120)).toBe(true);
  });

  test("drills are graded on their range", () => {
    const take = sampleTake(TakeMode.drill(range(3, 7), 3));
    take.statuses = [pending, pending, pending, correct, correct, substituted("the"), pending, pending, pending, pending];
    take.outcomes = ["notReached", "notReached", "notReached", "clean", "clean", "missed", "notReached", "notReached", "notReached", "notReached"];
    take.hints = [];
    take.events = [];
    const report = ReportBuilder.report(take, sampleDocument);
    // Range [3, 7): reached 3 of 4 (up to token 5), 2 of those said, token 4 hidden and clean.
    expect(report.reached).toBe(0.75);
    expect(report.accuracy).toBe(2.0 / 3.0);
    expect(report.fromMemory).toBe(0.25);
    expect(report.paragraphs.map((paragraph) => paragraph.paragraph)).toEqual([0]);
    expect(report.troubleSpots).toEqual([{ sentence: 1, score: 3, missedWords: 1, hints: 0, restarts: 0 }]);
    expect(report.targetDelta).toBeUndefined();
  });
});
