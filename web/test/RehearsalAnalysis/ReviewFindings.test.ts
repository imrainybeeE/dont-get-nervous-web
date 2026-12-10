import { describe, expect, test } from "vitest";
import type { TokenOutcome, Visibility } from "../../src/Memorise/index.ts";
import { ReportBuilder, TakeDetail, TakeMode } from "../../src/RehearsalAnalysis/index.ts";
import { ScriptDocument } from "../../src/ScriptModel/index.ts";
import { HeardWord, TokenStatus } from "../../src/ScriptTracking/index.ts";
import { newUUID } from "../../src/Support/UUID.ts";

describe("ReportReviewFindings", () => {
  /** "Today I want to tell you about a" then an immediate restart "tell you about a problem every". */
  test("a restart is not reported as a pause", () => {
    const document = new ScriptDocument("Today I want to tell you about a problem every student has.", "en");
    const first = ["Today", "I", "want", "to", "tell", "you", "about", "a"];
    const second = ["tell", "you", "about", "a", "problem", "every", "student", "has"];
    const heard: HeardWord[] = [];
    let clock = 0.0;
    for (const word of [...first, ...second]) {
      heard.push(HeardWord.make(word, clock, clock + 0.3, 0.95));
      clock += 0.4;
    }
    const times = Array<number | undefined>(document.tokens.length).fill(undefined);
    for (const [index, word] of heard.entries()) {
      const token = index < first.length ? index : index - first.length + 4;
      times[token] = word.start;
    }
    const take = TakeDetail.make({
      scriptID: newUUID(), revision: document.revision, mode: TakeMode.fullRun, startedAt: new Date(), duration: clock,
      statuses: Array<TokenStatus>(document.tokens.length).fill(TokenStatus.correct),
      visibility: Array<Visibility>(document.tokens.length).fill("shown"),
      outcomes: Array<TokenOutcome>(document.tokens.length).fill("clean"),
      tokenTimes: times, heardWords: heard, extraWords: [],
      events: [{ kind: "restart", fromToken: 8, toToken: 4, at: 3.3 }], hints: [],
    });
    expect(ReportBuilder.report(take, document).longPauses).toHaveLength(0);
  });

  test("a pause for a stage direction is not a long pause", () => {
    const document = new ScriptDocument("Good morning judges. (Tear the paper.) We built a coach.", "en");
    const starts = [0, 0.4, 0.8, 7, 7.4, 7.8, 8.2];
    const heard = document.tokens.slice(0, starts.length).map((token, index) => {
      const start = starts[index]!;
      return HeardWord.make(token.text, start, start + 0.3, 0.95);
    });
    const count = document.tokens.length;
    const take = TakeDetail.make({
      scriptID: newUUID(), revision: document.revision, mode: TakeMode.fullRun, startedAt: new Date(), duration: 8.5,
      statuses: Array<TokenStatus>(count).fill(TokenStatus.correct), visibility: Array<Visibility>(count).fill("shown"),
      outcomes: Array<TokenOutcome>(count).fill("clean"), tokenTimes: starts, heardWords: heard, extraWords: [],
      events: [], hints: [],
    });
    expect(ReportBuilder.report(take, document).longPauses).toHaveLength(0);
    const untimed = { ...take, heardWords: [] };
    expect(ReportBuilder.report(untimed, document).longPauses).toHaveLength(0);
  });

  /** Meaning mode times only key words, so the last timed word before the direction is "Look", not "this". */
  test("a stage direction pause is excused when only key words are timed", () => {
    const document = new ScriptDocument("Look at this. [Hold up a bottle] It takes many years to break down.", "en");
    const starts = [0, 0.4, 0.8, 14, 14.4, 14.8, 15.2, 15.6, 16, 16.4];
    const heard = document.tokens.slice(0, starts.length).map((token, index) => {
      const start = starts[index]!;
      return HeardWord.make(token.text, start, start + 0.3, 0.95);
    });
    const count = document.tokens.length;
    const times = document.tokens.map((token, index) => token.isContentWord ? starts[index] : undefined);
    const take = TakeDetail.make({
      scriptID: newUUID(), revision: document.revision, mode: TakeMode.fullRun, startedAt: new Date(), duration: 17,
      statuses: Array<TokenStatus>(count).fill(TokenStatus.correct), visibility: Array<Visibility>(count).fill("shown"),
      outcomes: Array<TokenOutcome>(count).fill("clean"), tokenTimes: times, heardWords: heard, extraWords: [],
      events: [], hints: [],
    });
    expect(ReportBuilder.report(take, document).longPauses).toHaveLength(0);
  });

  test("words the recogniser was unsure of do not lower from memory", () => {
    const document = new ScriptDocument("Today I want to tell you about a problem.", "en");
    const count = document.tokens.length;
    const outcomes = Array<TokenOutcome>(count).fill("clean");
    outcomes[7] = "unclear";
    const statuses = Array<TokenStatus>(count).fill(TokenStatus.correct);
    statuses[7] = TokenStatus.unclear;
    const take = TakeDetail.make({
      scriptID: newUUID(), revision: document.revision, mode: TakeMode.fullRun, startedAt: new Date(), duration: 5,
      statuses, visibility: Array<Visibility>(count).fill("hidden"), outcomes,
      tokenTimes: Array.from({ length: count }, (_, index) => index * 0.4), heardWords: [], extraWords: [], events: [], hints: [],
    });
    expect(ReportBuilder.report(take, document).fromMemory).toBe(1);
  });

  test("fillers count the same with or without punctuation", () => {
    const document = new ScriptDocument("Hello judges.", "en");
    const take = TakeDetail.make({
      scriptID: newUUID(), revision: document.revision, mode: TakeMode.fullRun, startedAt: new Date(), duration: 2,
      statuses: [TokenStatus.correct, TokenStatus.correct], visibility: ["shown", "shown"], outcomes: ["clean", "clean"],
      tokenTimes: [0, 1], heardWords: [],
      extraWords: [
        { word: HeardWord.make("Um,"), afterToken: 0, isFiller: true },
        { word: HeardWord.make("um"), afterToken: 1, isFiller: true },
      ],
      events: [], hints: [],
    });
    expect(ReportBuilder.report(take, document).fillers).toEqual({ um: 2 });
  });
});
