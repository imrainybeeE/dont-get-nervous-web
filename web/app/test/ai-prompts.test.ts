import { expect, test } from "vitest";
import { CoachPrompt, CoachTools } from "../../src/CoachAgent/index.ts";
import { JudgePrompt } from "../../src/CoachAgent/Judge.ts";
import { homeCoachPrompt } from "../src/data/homeCoach.ts";

test("every AI prompt keeps sentence labels for tools and quotes the sentence instead", () => {
  for (const prompt of [CoachPrompt.system, homeCoachPrompt, JudgePrompt.system]) {
    expect(prompt).toMatch(/never write them/);
    expect(prompt).toContain("quoting its first few words");
  }
  expect(CoachPrompt.system).not.toContain("Cite S numbers");
});

test("the workspace coach knows the controls that exist and names no others", () => {
  for (const control of ["Rehearse (or the R key)", "Blackout (or B)", "More menu (··· at the top)", "Drill a part", "Judge round", "Takes", "Script options", "H shows a hint"]) {
    expect(CoachPrompt.system).toContain(control);
  }
  expect(CoachPrompt.system).toContain("Never mention a button or feature that isn't listed here.");
  expect(CoachPrompt.system).toContain('"Drill this" button');
});

test("the coach's drill and edit reasons speak to the student", () => {
  expect(CoachPrompt.system).toContain('every reason you give a tool, so speak to them as "you"');
});

test("the judge speaks to the student and credits only what they said", () => {
  expect(JudgePrompt.system).toContain('Speak to the student as "you"');
  expect(JudgePrompt.system).toContain("Credit only what the spoken answer contains");
});

test("the coach keeps take IDs to its tools and writes its advice once around a drill", () => {
  expect(CoachPrompt.system).toContain("Sentence and paragraph labels (S1, P2) and take IDs are for tools only");
  expect(CoachPrompt.system).toContain("call suggest_drill before you write your reply, and write the reply once");
});

test("the coach doesn't restate in its reply what its drill card already says", () => {
  expect(CoachPrompt.system).toContain("appears under your reply with a \"Drill this\" button, showing your reason, so don't repeat that reason in your reply");
});

test("a drill's reason only names what slipped; the reply gives the advice, so the card and the reply don't say it twice", () => {
  const drill = CoachTools.specs.find(spec => spec.name === "suggest_drill");
  expect(JSON.stringify(drill)).toContain("Your reply gives the advice; don't repeat it here.");
});
