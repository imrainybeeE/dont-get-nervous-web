import { describe, expect, test } from "vitest";
import type { TokenOutcome, Visibility } from "../../src/Memorise/index.ts";
import { TakeDetail, TakeMode, TrendBuilder } from "../../src/RehearsalAnalysis/index.ts";
import { ScriptDocument, type ScriptRevision } from "../../src/ScriptModel/index.ts";
import { TokenStatus } from "../../src/ScriptTracking/index.ts";
import { range } from "../../src/Support/Range.ts";
import { newUUID } from "../../src/Support/UUID.ts";

const sampleDocument = new ScriptDocument("Hello brave judges. We built a coach.\n\nIt listens closely.", "en");
function approx(actual: number | undefined, expected: number, tolerance = 1e-9): boolean {
  return actual !== undefined && Math.abs(actual - expected) < tolerance;
}

/** A take of `sampleDocument` (10 tokens, sentences ending at tokens 2, 6 and 9) where every word started hidden,
 * the first `clean` words came out clean, and the last word of each sentence in `missed` was said wrong. */
function take({ day, clean, missed = [], duration = 60, mode = TakeMode.fullRun, revision = sampleDocument.revision }: {
  day: number; clean: number; missed?: number[]; duration?: number; mode?: TakeMode; revision?: ScriptRevision;
}): TakeDetail {
  const statuses = Array<TokenStatus>(10).fill(TokenStatus.correct);
  const outcomes = Array.from({ length: 10 }, (_, index): TokenOutcome => index < clean ? "clean" : "hintedFull");
  for (const sentence of missed) {
    const last = sampleDocument.sentences[sentence]!.tokenRange.upperBound - 1;
    statuses[last] = TokenStatus.substituted("x");
    outcomes[last] = "missed";
  }
  return TakeDetail.make({
    scriptID: newUUID(), revision, mode, startedAt: new Date(day * 86_400 * 1000), duration,
    statuses, visibility: Array<Visibility>(10).fill("hidden"), outcomes,
    tokenTimes: Array.from({ length: 10 }, (_, index) => index), heardWords: [], extraWords: [], events: [], hints: [],
  });
}

describe("TrendBuilder", () => {
  test("trends over the current revision", () => {
    const other = new ScriptDocument("An older draft.", "en").revision;
    const takes = [
      take({ day: 4, clean: 5, missed: [1, 2] }),
      take({ day: 1, clean: 2, missed: [0], duration: 100 }),
      take({ day: 6, clean: 5, missed: [0], duration: 80 }),
      take({ day: 3, clean: 4, missed: [1] }),
      take({ day: 2, clean: 3 }),
      take({ day: 5, clean: 6, missed: [1] }),
      take({ day: 7, clean: 10, mode: TakeMode.drill(range(0, 3), 3) }),
      take({ day: 8, clean: 10, revision: other }),
    ];
    const trend = TrendBuilder.trend(takes, sampleDocument);

    expect(trend.points.map((point) => point.takeID)).toEqual(takes.slice(0, 6)
      .sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime()).map((value) => value.id));
    const fromMemory = trend.points.map((point) => point.fromMemory);
    for (const [index, expected] of [0.2, 0.3, 0.4, 0.5, 0.6, 0.4].entries()) {
      expect(approx(fromMemory[index], expected)).toBe(true);
    }
    expect(trend.points.map((point) => point.accuracy)).toEqual([0.9, 1, 0.9, 0.8, 0.9, 0.9]);
    // 10 said words (9 for the takes with a mistake) between 0 s and 9 s.
    expect(approx(trend.points[1]?.pace, 10.0 / 9.0 * 60)).toBe(true);
    expect(approx(trend.bestFromMemory, 0.6)).toBe(true);

    // Sentence 1 was trouble in days 3, 4 and 5 (score 3 each). Sentence 0 was trouble on days 1 and 6,
    // but day 1 is outside the last five takes. Sentence 2 was trouble only once.
    expect(trend.persistentTrouble).toEqual([{ sentence: 1, takes: 3, totalScore: 9 }]);

    const change = trend.change;
    expect(change).toBeDefined();
    expect(approx(change?.fromMemory, 0.2)).toBe(true);
    expect(approx(change?.accuracy, 0)).toBe(true);
    expect(change?.duration).toBe(-20);
    expect(approx(change?.pace, 0)).toBe(true);
  });

  test("one take has no change", () => {
    const trend = TrendBuilder.trend([take({ day: 1, clean: 3 })], sampleDocument);
    expect(trend.points).toHaveLength(1);
    expect(trend.change).toBeUndefined();
    expect(trend.persistentTrouble).toHaveLength(0);
    expect(approx(trend.bestFromMemory, 0.3)).toBe(true);
  });

  test("no takes", () => {
    const trend = TrendBuilder.trend([], sampleDocument);
    expect(trend.points).toHaveLength(0);
    expect(trend.bestFromMemory).toBeUndefined();
    expect(trend.change).toBeUndefined();
  });
});
