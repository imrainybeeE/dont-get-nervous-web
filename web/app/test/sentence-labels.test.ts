import { expect, test } from "vitest";
import { InMemoryCoachToolbox } from "../../src/CoachAgent/index.ts";
import { ScriptDocument } from "../../src/ScriptModel/index.ts";
import { withoutSentenceLabels } from "../src/data/coach.ts";

const body = "Good morning, everyone.\n\nEvery day our canteen throws away three hundred plastic cups and lids. That is why we need refill stations.\n\nThank you.";
const document = new ScriptDocument(body, "en");

test("labels map to the sentences the coach's tools numbered", async () => {
  const script = await InMemoryCoachToolbox.make({ title: "Refill", document }).script();
  expect(script).toContain("S2 Every day our canteen throws away three hundred plastic cups and lids.");
  expect(withoutSentenceLabels("S2 states a fact.", document)).toBe("“Every day our canteen throws away…” states a fact.");
  expect(withoutSentenceLabels("Start with S1.", document)).toBe("Start with “Good morning, everyone.”");
});

test("ranges become two openings joined by to", () => {
  expect(withoutSentenceLabels("Practise S1→S2 twice.", document)).toBe("Practise “Good morning, everyone.” to “Every day our canteen throws away…” twice.");
  expect(withoutSentenceLabels("Drill S2–S3.", document)).toBe("Drill “Every day our canteen throws away…” to “That is why we need refill…”");
  expect(withoutSentenceLabels("Did you mean S1?", document)).toBe("Did you mean “Good morning, everyone.”?");
  expect(withoutSentenceLabels("Look at **S4**", document)).toBe("Look at **“Thank you.”**");
});

test("a range of one sentence names it once", () => {
  // The drill tool tells the coach "a Drill this button for S2–S2", and the coach may say it back.
  expect(withoutSentenceLabels("I've set up a drill for S2–S2.", document)).toBe("I've set up a drill for “Every day our canteen throws away…”");
  expect(withoutSentenceLabels("Practise S1 to S1 again.", document)).toBe("Practise “Good morning, everyone.” again.");
  expect(withoutSentenceLabels("Practise S3→S3.")).toBe("Practise sentence 3.");
});

test("a label with no such sentence, and every label on Home, become sentence numbers", () => {
  expect(withoutSentenceLabels("S9 is missing", document)).toBe("sentence 9 is missing");
  expect(withoutSentenceLabels("In Refill, S3 slips. Practise S1→S2.")).toBe("In Refill, sentence 3 slips. Practise sentences 1 to 2.");
});

test("words that only contain an S and a number stay", () => {
  expect(withoutSentenceLabels("Use SPM tips, MS2 notes and S3D printing.", document)).toBe("Use SPM tips, MS2 notes and S3D printing.");
});

test("a label the AI already quotes in brackets gives way to its quote", () => {
  expect(withoutSentenceLabels("Practise sentence S2 (“Every day our canteen…”) slowly.", document)).toBe("Practise sentence “Every day our canteen…” slowly.");
  expect(withoutSentenceLabels('Try S1 ("Good morning, everyone.") again.', document)).toBe('Try "Good morning, everyone." again.');
});
