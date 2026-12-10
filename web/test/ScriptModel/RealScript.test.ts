import { describe, expect, test } from "vitest";
import { MatchUnit, Unitizer } from "../../src/ScriptModel/MatchUnit.ts";
import { ScriptDocument } from "../../src/ScriptModel/ScriptDocument.ts";

const unit = (word: string): MatchUnit => Unitizer.units([word], "en")[0] as MatchUnit;

/** Features of real speech scripts that the tracker must not expect to hear. */
describe("RealScript", () => {
  test("stage directions are shown but not spoken", () => {
    const body = "(hold up the script, tear it)\nGood morning. Time? [slow down] That's the one.\n（停顿）谢谢。";
    const document = new ScriptDocument(body, "en");
    expect(document.tokens.map((t) => t.text)).toEqual(["Good", "morning", "Time", "That's", "the", "one", "谢谢"]);
    expect(document.cues.map((cue) => document.text(cue))).toEqual(["(hold up the script, tear it)", "[slow down]", "（停顿）"]);
  });

  test("an unclosed bracket does not hide the rest of the script", () => {
    const document = new ScriptDocument("Good morning (judges\nWe built a coach.", "en");
    expect(document.tokens.map((t) => t.text)).toEqual(["Good", "morning", "judges", "We", "built", "a", "coach"]);
  });

  test("either word of an alternative counts", () => {
    const document = new ScriptDocument("Good morning/afternoon teachers.", "en");
    expect(document.tokens.map((t) => t.text)).toEqual(["Good", "morning/afternoon", "teachers"]);
    const expected = document.units[1] as MatchUnit;
    for (const said of ["morning", "afternoon"]) expect(MatchUnit.similarity(expected, unit(said))).toBe(1);
    expect(MatchUnit.similarity(expected, unit("evening"))).toBeLessThan(1);
  });

  test("British and American spellings are the same word", () => {
    const pairs = [
      ["realise", "realize"], ["realised", "realized"], ["organisation", "organization"], ["analyse", "analyze"],
      ["colour", "color"], ["favourite", "favorite"], ["centre", "center"], ["metres", "meters"],
      ["practise", "practice"], ["programme", "program"],
    ];
    for (const [british, american] of pairs) expect(unit(british as string).key, `${british} / ${american}`).toBe(unit(american as string).key);
    const unchanged = ["rise", "wise", "your", "hours", "our", "acre"];
    expect(unchanged.map((w) => unit(w).key)).toEqual(unchanged);
  });
});
