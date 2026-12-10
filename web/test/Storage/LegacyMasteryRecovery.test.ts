import { expect, test } from "vitest";
import { FadeEngine, FadeSettings, MasterySnapshot } from "../../src/Memorise/index.ts";
import { Script, ScriptDocument } from "../../src/ScriptModel/index.ts";
import { TakeMode } from "../../src/RehearsalAnalysis/index.ts";
import { StoredMastery } from "../../src/Storage/Values.ts";
import { Sample } from "./TestSupport.ts";

const script = Script.make({title:"Speech", body:"One two three.", language:"en"});
const document = new ScriptDocument(script);
const texts = document.tokens.map(t => t.text);
const clean = document.tokens.map(() => "clean" as const);
const baseline = (rounds: number): StoredMastery => ({
  tokenTexts: texts,
  snapshot: Array.from({length: rounds}).reduce<MasterySnapshot>(current =>
    FadeEngine.applying(clean, current, document, FadeSettings.default), MasterySnapshot.fresh(document)),
});
const take = () => Sample.take(script, new Date()).detail;

const reconcile = (stored: StoredMastery, details: readonly ReturnType<typeof take>[], other?: StoredMastery) =>
  StoredMastery.reconcileLegacy(stored, other, document, script.id, details);

test("legacy clean recovery uses unique take IDs as a lower bound, never adds an anonymous baseline", () => {
  const one = take(), two = take(), three = take();
  const old = baseline(2);
  expect(reconcile(old, [one, one, two])).toEqual(old);
  const repaired = reconcile(old, [one, two, two, three]);
  expect(repaired?.snapshot).toEqual(baseline(3).snapshot);
  expect(repaired?.evidence).toBeUndefined();
  expect(reconcile(repaired!, [one, two, three])).toEqual(repaired);
  expect(reconcile(baseline(5), [one, two, three])).toEqual(baseline(5));
});

test("legacy recovery excludes drills, other scripts and revisions, and repairs mixed outcomes conservatively", () => {
  const one = take(), two = take(), three = take();
  expect(reconcile(baseline(2), [
    one, two, {...three, mode: TakeMode.drill({lowerBound:0, upperBound:1}, 1)},
  ])).toEqual(baseline(2));
  const other = Script.make({title:"Other", body:script.body, language:"en"});
  expect(reconcile(baseline(2), [
    one, two, Sample.take(other, new Date()).detail,
  ])).toEqual(baseline(2));
  const changed = {...script, body:"One two four."};
  expect(reconcile(baseline(2), [
    one, two, Sample.take(changed, new Date()).detail,
  ])).toEqual(baseline(2));
  const repaired = reconcile(baseline(2), [
    one, two, Sample.take(script, new Date(), new Set([0])).detail,
  ]);
  expect(repaired?.snapshot.rounds).toBe(3);
  expect(repaired?.snapshot.tokens[0]).toEqual({cleanTotal:2, missTotal:1, hintTotal:0, cleanStreak:0, lastOutcome:undefined});
  expect(repaired?.snapshot.tokens[1]).toMatchObject({cleanTotal:3, cleanStreak:3});
});

test("mixed legacy aggregates preserve independent counter bounds without replaying anonymous rounds", () => {
  const historical = baseline(5);
  const cleanTake = take();
  const hintedTake = {...take(), outcomes: ["hintedFull", "clean", "unclear"] as const};
  const missedTake = {...take(), outcomes: ["missed", "clean", "notReached"] as const};
  const hinted = {...hintedTake, outcomes: [...hintedTake.outcomes]};
  const missed = {...missedTake, outcomes: [...missedTake.outcomes]};
  const afterClean = StoredMastery.applyingTake(historical, document, cleanTake.id, cleanTake.outcomes, FadeSettings.default, new Date());
  const here = StoredMastery.applyingTake(afterClean, document, missed.id, missed.outcomes, FadeSettings.default, new Date());
  const there = {...historical, snapshot: FadeEngine.applying(hinted.outcomes, historical.snapshot, document, FadeSettings.default)};
  const repaired = reconcile(here, [cleanTake, hinted, hinted, missed], there)!;
  expect(repaired.snapshot.rounds).toBe(8); // 6 proven cleans, 1 hint and 1 miss are disjoint outcomes.
  expect(repaired.snapshot.tokens[0]).toMatchObject({cleanTotal:6, hintTotal:1, missTotal:1, cleanStreak:0});
  expect(repaired.snapshot.tokens[1]).toMatchObject({cleanTotal:7, cleanStreak:7});
  expect(reconcile(repaired, [missed, hinted, cleanTake, hinted], here)).toEqual(repaired);
  expect(reconcile(there, [missed, hinted, cleanTake], here)).toEqual(repaired);
});

test("conflicting outcomes for a repeated take ID cannot establish independent progress", () => {
  const one = take();
  const here = StoredMastery.applyingTake(undefined, document, one.id, one.outcomes, FadeSettings.default, new Date());
  const missed = {...one, outcomes: Sample.take(script, new Date(), new Set([0])).detail.outcomes};
  const there = StoredMastery.applyingTake(undefined, document, one.id, missed.outcomes, FadeSettings.default, new Date());
  expect(reconcile(here, [one, missed], there)).toBeUndefined();
  expect(reconcile(here, [missed])).toBeUndefined();
});

test("an incomplete legacy take history cannot change a larger anonymous aggregate", () => {
  const historical = baseline(5);
  const unproven = Sample.take(script, new Date(), new Set([0])).detail;
  expect(reconcile(historical, [unproven])).toEqual(historical);
});

test("incompatible token boundaries and non-grading outcomes cannot manufacture word progress", () => {
  const one = take();
  const mismatched = {...take(), tokenTexts:["One", "twothree", ""]};
  const partial = {...take(), outcomes: ["unclear", "notReached", "notReached"] as const};
  const recovered = reconcile(baseline(1), [one, mismatched, {...partial, outcomes:[...partial.outcomes]}])!;
  expect(recovered.snapshot.rounds).toBe(2);
  expect(recovered.snapshot.tokens).toEqual(baseline(1).snapshot.tokens);
});
