// Edge cases the other tests do not reach.
import { describe, expect, test } from "vitest";
import { ReportBuilder, TakeDetail, TakeMode } from "../../src/RehearsalAnalysis/index.ts";
import { ScriptDocument } from "../../src/ScriptModel/index.ts";
import { HeardWord, TokenStatus } from "../../src/ScriptTracking/index.ts";
import { newUUID } from "../../src/Support/UUID.ts";

describe("RehearsalAnalysis edge cases", () => {
  test("filler counts lowercase with no final-sigma rule", () => {
    const document = new ScriptDocument("Hello judges.", "en");
    const take = TakeDetail.make({
      scriptID: newUUID(), revision: document.revision, mode: TakeMode.fullRun, startedAt: new Date(0), duration: 2,
      statuses: [TokenStatus.correct, TokenStatus.correct], visibility: ["shown", "shown"], outcomes: ["clean", "clean"],
      tokenTimes: [0, 1], heardWords: [], events: [], hints: [],
      extraWords: [{ word: HeardWord.make("ΟΣ"), isFiller: true }, { word: HeardWord.make("οσ"), isFiller: true }],
    });
    expect(ReportBuilder.report(take, document).fillers).toEqual({ οσ: 2 });
  });
});
