import { describe, expect, test } from "vitest";
import { FadeEngine, FadeSettings, MasterySnapshot, TokenMastery } from "../../src/Memorise/index.ts";
import { ScriptDocument } from "../../src/ScriptModel/index.ts";

describe("FadeReviewFindings", () => {
  test("step back still steps back when first letter and hidden need the same rounds", () => {
    const document = new ScriptDocument("Hello brave judges.", "en");
    const settings = FadeSettings.make({ cleanRoundsToInitial: 2, cleanRoundsToHidden: 2, onMiss: "stepBack" });
    let mastery = MasterySnapshot.make({ revision: document.revision, tokens: Array.from({ length: 3 }, () => TokenMastery.make({ cleanStreak: 2 })) });
    expect(FadeEngine.visibility(document, mastery, settings)).toEqual(["hidden", "hidden", "hidden"]);
    mastery = FadeEngine.applying(["clean", "missed", "clean"], mastery, document, settings);
    expect(FadeEngine.visibility(document, mastery, settings)[1]).not.toBe("hidden");
  });
});
