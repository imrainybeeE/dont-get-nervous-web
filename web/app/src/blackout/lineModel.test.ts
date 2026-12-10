import { afterEach, describe, expect, test } from "vitest";
import { FadeSettings, HintSettings, MasterySnapshot } from "../../../src/Memorise/index.ts";
import { ManualSessionClock, RehearsalSession } from "../../../src/Rehearsal/index.ts";
import { TakeMode } from "../../../src/RehearsalAnalysis/index.ts";
import { Script, ScriptDocument } from "../../../src/ScriptModel/index.ts";
import { heard, FakeSpeech } from "../../../test/Rehearsal/Fakes.ts";
import { LineModel, outcomeOf, reachedEnd, type LineWord, type LineUpdate } from "./lineModel.ts";

const script = Script.make({
  title: "Practice",
  body: "Good morning judges. Today I want to tell you about a problem every student faces. Practice makes their speeches clearer.",
  language: "en",
  strictness: "verbatim",
});
const document = new ScriptDocument(script);
const hints = HintSettings.make({ enabled: true });
const sessions: RehearsalSession[] = [];

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.finish()));
});

async function rehearsal() {
  const clock = new ManualSessionClock();
  const session = new RehearsalSession({
    script, document, mode: TakeMode.fullRun,
    mastery: MasterySnapshot.fresh(document),
    fade: FadeSettings.make({ cleanRoundsToInitial: 0, cleanRoundsToHidden: 0 }),
    hints, speech: new FakeSpeech(), recordingFileName: undefined,
    contextualStrings: [], clock,
  });
  sessions.push(session);
  const model = new LineModel();
  const update = () => model.update({ tokens: session.tokens, liveCursor: session.liveCursor });
  await session.start();
  expect(session.phase).toBe("listening");
  update();

  function speak(text: string, kind: "final" | "volatile" = "final"): LineUpdate {
    const words = heard(text, clock.now);
    clock.advance(words.length * 0.5);
    session.handle({ kind, words, at: clock.now });
    return update();
  }
  function pause(seconds: number): LineUpdate {
    clock.advance(seconds);
    session.tick(clock.now);
    return update();
  }
  function peek(): LineUpdate {
    session.requestHint();
    return update();
  }
  return { session, model, update, speak, pause, peek };
}

const looks = (words: readonly LineWord[]) => words.map(({ index, kind }) => ({ index, kind }));
const indices = (words: readonly LineWord[]) => words.map(({ index }) => index);
function expectQuiet(update: LineUpdate): void {
  expect(update).toMatchObject({ fresh: [], retracted: [], restyled: [], healed: [], held: [], flipped: [] });
}
function wordAt(model: LineModel, index: number): LineWord {
  const word = model.word(index);
  if (!word) throw new Error(`Expected word ${index} on the line`);
  return word;
}

describe("Blackout line model with a real rehearsal", () => {
  test("correct recognition pops words in, in script order, only once", async () => {
    const { model, speak, update } = await rehearsal();
    const first = speak("Good morning");
    expect(looks(first.fresh)).toEqual([{ index: 0, kind: "said" }, { index: 1, kind: "said" }]);
    expect(first).toMatchObject({ held: [], flipped: [], retracted: [], restyled: [], healed: [], liveCursor: 2 });
    const next = speak("judges Today");
    expect(looks(next.fresh)).toEqual([{ index: 2, kind: "said" }, { index: 3, kind: "said" }]);
    expect(next).toMatchObject({ held: [], flipped: [], liveCursor: 4 });
    expect(indices(model.words)).toEqual([0, 1, 2, 3]);
    expectQuiet(update());
  });

  test("a substitution stays held until a later word lands", async () => {
    const { model, speak, update } = await rehearsal();
    speak("Good morning judges Today I");
    const wrong = speak("need");
    const word = wordAt(model, 5);
    expect(wrong.fresh).toEqual([word]);
    expect(wrong.held).toEqual([word]);
    expect(word).toMatchObject({ index: 5, kind: "held", target: "miss", heard: "need" });
    expect(wrong.flipped).toEqual([]);
    expectQuiet(update());
    const next = speak("to tell");
    expect(looks(next.fresh)).toEqual([{ index: 6, kind: "said" }, { index: 7, kind: "said" }]);
    expect(next.flipped).toEqual([word]);
    expect(word).toMatchObject({ kind: "miss", heard: "need" });
    expect(model.expireHold(word)).toBe(false);
  });

  test("a hold can expire without another recognised word", async () => {
    const { model, speak, update } = await rehearsal();
    speak("Good morning judges Today I");
    const wrong = speak("need");
    const word = wordAt(model, 5);
    expect(wrong.held).toEqual([word]);
    expect(word.kind).toBe("held");
    expect(model.expireHold(word)).toBe(true);
    expect(word).toMatchObject({ kind: "miss", heard: "need" });
    expect(model.expireHold(word)).toBe(false);
    expectQuiet(update());
  });

  test.each([false, true])("corrected recognition heals a word (hold already expired: %s)", async (expired) => {
    const { model, speak } = await rehearsal();
    speak("Good morning judges Today I");
    const wrong = speak("need", "volatile");
    const word = wordAt(model, 5);
    expect(wrong.held).toEqual([word]);
    expect(word).toMatchObject({ kind: "held", target: "miss", heard: "need" });
    if (expired) {
      expect(model.expireHold(word)).toBe(true);
      expect(word.kind).toBe("miss");
    }
    const corrected = speak("want");
    expect(corrected.healed).toEqual([word]);
    expect(corrected.restyled).toEqual([word]);
    expect(corrected).toMatchObject({ fresh: [], flipped: [], retracted: [] });
    expect(word).toMatchObject({ kind: "said", heard: undefined });
    expect(model.expireHold(word)).toBe(false);
  });

  test("a stale hold timer cannot cut a newer hold short", async () => {
    const { model, speak } = await rehearsal();
    speak("Good morning judges Today I");
    const wrong = speak("need", "volatile");
    const word = wordAt(model, 5);
    expect(wrong.held).toEqual([word]);
    expect(word).toMatchObject({ kind: "held", target: "miss", heard: "need" });
    const first = word.heldAt;
    const corrected = speak("want", "volatile");
    expect(corrected.healed).toEqual([word]);
    expect(word.kind).toBe("said");
    const wrongAgain = speak("need", "volatile");
    expect(wrongAgain.held).toEqual([word]);
    expect(model.word(5)).toBe(word);
    expect(word).toMatchObject({ kind: "held", target: "miss", heard: "need" });
    expect(word.heldAt).toBeGreaterThan(first);
    expect(model.expireHold(word, first)).toBe(false);
    expect(word.kind).toBe("held");
    expect(model.expireHold(word, word.heldAt)).toBe(true);
    expect(word.kind).toBe("miss");
  });

  test("expireAllHolds turns every waiting miss red", async () => {
    const { session, model, speak } = await rehearsal();
    speak("Good morning judges Today I want to tell you about a problem every student faces Practice makes their speeches");
    const last = speak("brighter");
    const word = wordAt(model, 19);
    expect(reachedEnd(session)).toBe(true);
    expect(last.held).toEqual([word]);
    expect(word).toMatchObject({ kind: "held", target: "miss", heard: "brighter" });
    expect(model.expireAllHolds()).toEqual([word]);
    expect(word.kind).toBe("miss");
    expect(model.expireAllHolds()).toEqual([]);
  });

  test("jumping over a sentence holds its skipped words until the next word lands", async () => {
    const { model, speak } = await rehearsal();
    speak("Good morning judges");
    const skipped = speak("Practice makes their");
    const skippedIndices = Array.from({ length: 12 }, (_, offset) => offset + 3);
    expect(indices(skipped.held)).toEqual(skippedIndices);
    expect(skipped.held.every((word) => word.kind === "held" && word.target === "skip")).toBe(true);
    expect(indices(skipped.fresh)).toEqual([...skippedIndices, 15, 16, 17]);
    expect(skipped.flipped).toEqual([]);
    const later = speak("speeches");
    expect(looks(later.fresh)).toEqual([{ index: 18, kind: "said" }]);
    expect(looks(later.flipped)).toEqual(skippedIndices.map((index) => ({ index, kind: "skip" })));
    expect(model.words.filter((word) => word.kind === "skip").map((word) => word.index)).toEqual(skippedIndices);
  });

  test("a speaker restart backs up the cursor but retains committed words", async () => {
    const { session, model, speak } = await rehearsal();
    speak("Good morning judges");
    const first = speak("Today I want to tell you about");
    expect(indices(first.fresh)).toEqual([3, 4, 5, 6, 7, 8, 9]);
    // The real verbatim tracker keeps committed grades on a backward jump until
    // the new pass overwrites them; it does not turn them back into pending.
    const restart = speak("Today I want");
    expect(restart.liveCursor).toBe(6);
    expectQuiet(restart);
    expect(indices(model.words)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const repeated = speak("to tell you about a problem");
    expect(looks(repeated.fresh)).toEqual([{ index: 10, kind: "said" }, { index: 11, kind: "said" }]);
    const result = await session.finish();
    expect(result.report.restarts).toBe(1);
  });

  test("a restart of provisional speech retracts pending words and re-pops them when said again", async () => {
    const { session, model, speak } = await rehearsal();
    speak("Good morning judges");
    expect(indices(speak("Today I want to tell you about", "volatile").fresh)).toEqual([3, 4, 5, 6, 7, 8, 9]);
    const restarted = speak("Today I want", "volatile");
    expect(restarted.liveCursor).toBe(6);
    expect(indices(restarted.retracted)).toEqual([6, 7, 8, 9]);
    expect(restarted.fresh).toEqual([]);
    expect(session.tokens.slice(6, 10).map((token) => token.status.kind)).toEqual(["pending", "pending", "pending", "pending"]);
    expect(indices(model.words)).toEqual([0, 1, 2, 3, 4, 5]);
    const repeated = speak("Today I want to tell you about");
    expect(looks(repeated.fresh)).toEqual([6, 7, 8, 9].map((index) => ({ index, kind: "said" })));
    expect(indices(model.words)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  test("a long pause reveals an initial hint, then a full hint, until the word is spoken", async () => {
    const { session, speak, pause } = await rehearsal();
    expect(speak("Good").hint).toBeUndefined();
    expect(session.liveCursor).toBe(1);
    expect(pause(hints.initialDelay - 0.25).hint).toBeUndefined();
    expect(pause(0.5).hint).toEqual({ index: 1, full: false });
    expect(pause(hints.fullDelay - 0.5).hint).toEqual({ index: 1, full: false });
    expect(pause(0.5).hint).toEqual({ index: 1, full: true });
    const said = speak("morning");
    expect(looks(said.fresh)).toEqual([{ index: 1, kind: "said" }]);
    expect(said.hint).toBeUndefined();
  });

  test("manual peek reveals the live word's hint while listening", async () => {
    const { session, speak, peek } = await rehearsal();
    expect(speak("Good").hint).toBeUndefined();
    expect(session.liveCursor).toBe(1);
    expect(peek().hint).toEqual({ index: 1, full: false });
    expect(peek().hint).toEqual({ index: 1, full: true });
    expect(speak("morning").hint).toBeUndefined();
  });

  test("finish reports ordered misses and skips and counts words recalled without a full hint", async () => {
    const { session, speak, peek, update } = await rehearsal();
    expect(reachedEnd(session)).toBe(false);
    speak("Good");
    expect(peek().hint).toEqual({ index: 1, full: false });
    expect(peek().hint).toEqual({ index: 1, full: true });
    speak("morning");
    expect(peek().hint).toEqual({ index: 2, full: false });
    speak("judges");
    speak("Practice makes");
    speak("there");
    expect(reachedEnd(session)).toBe(false);
    speak("speeches");
    speak("brighter");
    expect(reachedEnd(session)).toBe(true);
    expect(session.liveCursor).toBe(20);
    expect(session.tokens[17]?.status.kind).toBe("approximate");
    const result = await session.finish();
    update();
    const outcome = outcomeOf(session.tokens, result);
    expect(outcome.result).toBe(result);
    expect(outcome.wordCount).toBe(20);
    expect(outcome.marks).toEqual([
      ...Array.from({ length: 12 }, (_, offset) => ({ index: offset + 3, kind: "skip", heard: undefined })),
      { index: 19, kind: "miss", heard: "brighter" },
    ]);
    expect(outcome.fromMemory).toBe(6);
  });
});
