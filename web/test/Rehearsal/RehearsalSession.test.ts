import { describe, expect, test } from "vitest";
import { FadeSettings, HintLevel, HintSettings, MasterySnapshot, TokenMastery } from "../../src/Memorise/index.ts";
import { LiveToken } from "../../src/Rehearsal/LiveState.ts";
import { RehearsalSession } from "../../src/Rehearsal/RehearsalSession.ts";
import { ManualSessionClock } from "../../src/Rehearsal/SessionClock.ts";
import { TakeMode } from "../../src/RehearsalAnalysis/index.ts";
import { Script, ScriptDocument } from "../../src/ScriptModel/index.ts";
import { type RecognitionRequest, TokenStatus } from "../../src/ScriptTracking/index.ts";
import { range } from "../../src/Support/Range.ts";
import { FakeSpeech, FakeTracker, heard } from "./Fakes.ts";

describe("RehearsalSession", () => {
  // "Hello" "brave" "judges" | "We" "built" "a" "coach"
  function fixture() {
    const script = Script.make({ title: "Pitch", body: "Hello brave judges. We built a coach.", language: "en" });
    const speech = new FakeSpeech();
    const clock = new ManualSessionClock();
    const document = () => new ScriptDocument(script);

    function mastery(streak: number): MasterySnapshot {
      return MasterySnapshot.make({
        revision: document().revision,
        tokens: Array.from({ length: 7 }, () => TokenMastery.make({ cleanStreak: streak })),
      });
    }

    function session({
      script: chosen = script, mode = TakeMode.fullRun as TakeMode, streak = 0, speech: chosenSpeech = speech,
      recordingFileName = undefined as string | undefined,
    } = {}): RehearsalSession {
      const doc = new ScriptDocument(chosen);
      return new RehearsalSession({
        script: chosen,
        document: doc,
        mode,
        mastery: MasterySnapshot.make({
          revision: doc.revision,
          tokens: Array.from({ length: doc.tokens.length }, () => TokenMastery.make({ cleanStreak: streak })),
        }),
        fade: FadeSettings.default,
        hints: HintSettings.default,
        speech: chosenSpeech,
        recordingFileName,
        contextualStrings: ["judges"],
        tracker: new FakeTracker(doc),
        clock,
      });
    }

    return { speech, clock, mastery, session };
  }

  test("full run updates mastery", async () => {
    const { speech, clock, session: make } = fixture();
    const session = make({ recordingFileName: "take-1.m4a" });
    await session.start();
    expect(session.phase).toBe("listening");
    expect(speech.requests).toEqual([
      { language: "en", localeIdentifier: "en-SG", contextualStrings: ["judges"], recording: expect.anything() },
    ]);

    speech.send({ kind: "audioLevel", level: 0.5, at: 0.1 });
    speech.send({ kind: "final", words: heard("Hello brave judges", 1), at: 2 });
    speech.send({ kind: "final", words: heard("We built a coach", 3), at: 5 });
    clock.advance(6);
    const result = await session.finish();

    expect(session.phase).toBe("finished");
    expect(session.audioLevel).toBe(0.5);
    expect(session.pace).toBeUndefined();
    expect(session.tokens.map((token) => token.status)).toEqual(Array(7).fill(TokenStatus.correct));
    expect(speech.stops).toBe(1);
    expect(result.take.outcomes).toEqual(Array(7).fill("clean"));
    expect(result.take.heardWords.length).toBe(7);
    expect(result.take.duration).toBe(6);
    expect(result.take.audioFileName).toBe("take-1.m4a");
    expect(result.take.events).toEqual([{ kind: "reachedEnd", at: 6 }]);
    expect(result.mastery.tokens.map((token) => token.cleanStreak)).toEqual(Array(7).fill(1));
    expect(result.mastery.rounds).toBe(1);
    expect(result.report.accuracy).toBe(1);
    expect(await session.finish()).toEqual(result);
  });

  test("a stuck pause gives hints that count against the word", async () => {
    const { session: make } = fixture();
    const session = make({ streak: 2 });
    await session.start();
    session.handle({ kind: "final", words: heard("Hello", 1), at: 1 });

    session.tick(3.9);
    expect(session.activeHint).toBeUndefined();
    session.tick(4);
    expect(session.activeHint).toEqual({ tokenIndex: 1, level: HintLevel.initial, at: 4, manual: false });
    expect(LiveToken.display(session.tokens[1]!)).toBe("initial");
    session.tick(7);
    expect(session.activeHint?.level).toBe(HintLevel.full);
    expect(LiveToken.display(session.tokens[1]!)).toBe("shown");

    session.handle({ kind: "final", words: heard("brave judges", 8), at: 8.5 });
    expect(session.activeHint).toBeUndefined();
    expect(session.liveCursor).toBe(3);

    const result = await session.finish();
    expect(result.take.hints.map((hint) => hint.level)).toEqual([HintLevel.initial, HintLevel.full]);
    expect(result.take.outcomes.slice(0, 3)).toEqual(["clean", "hintedFull", "clean"]);
    expect(result.mastery.tokens[1]!.cleanStreak).toBe(0);
    expect(result.mastery.tokens[1]!.hintTotal).toBe(1);
    expect(result.mastery.tokens[0]!.cleanStreak).toBe(3);
    expect(result.report.troubleSpots).toEqual([{ sentence: 0, score: 3, missedWords: 0, hints: 2, restarts: 0 }]);
  });

  test("pause and resume keep the timeline continuous", async () => {
    const { speech, clock, session: make } = fixture();
    const session = make();
    await session.start();
    speech.send({ kind: "final", words: heard("Hello brave", 1), at: 2 });
    clock.advance(3);
    await session.pause();
    expect(session.phase).toBe("paused");
    expect(session.elapsed).toBe(3);
    expect(session.tokens[1]!.status).toEqual(TokenStatus.correct);

    clock.advance(100);
    await session.resume();
    expect(session.phase).toBe("listening");
    expect(speech.requests.length).toBe(2);
    speech.send({ kind: "final", words: [{ text: "judges", start: 0.5, end: 0.9 }], at: 1 });
    clock.advance(2);
    const result = await session.finish();

    expect(result.take.tokenTimes.slice(0, 3)).toEqual([1, 1.5, 3.5]);
    expect(result.take.heardWords.map((word) => word.start)).toEqual([1, 1.5, 3.5]);
    expect(result.take.duration).toBe(5);
    // The stream's own `ended` at each stop is ignored; the take ends once, at finish.
    expect(result.take.events).toEqual([{ kind: "reachedEnd", at: 5 }]);
  });

  test.each([0, 1, 2])("missing recording stretch %i keeps only the stretches before it, so nothing plays shifted", async (missing) => {
    class PartialSpeech extends FakeSpeech {
      override async start(request: RecognitionRequest) {
        return super.start(this.requests.length === missing ? { ...request, recording: undefined } : request);
      }
    }
    const speech = new PartialSpeech();
    const { clock, session: make } = fixture();
    const session = make({ speech, recordingFileName: "take.m4a" });
    await session.start();
    for (const [index, word] of ["Hello", "brave", "judges"].entries()) {
      speech.send({ kind: "final", words: heard(word, 0.5), at: 1 });
      clock.advance(2);
      if (index < 2) {
        await session.pause();
        clock.advance(10);
        await session.resume();
      }
    }
    const result = await session.finish();
    expect(result.take.duration).toBe(6);
    expect(result.take.tokenTimes.slice(0, 3)).toEqual([0.5, 2.5, 4.5]);
    expect(result.take.audioFileName).toBe(missing === 0 ? undefined : "take.m4a");
    expect(result.recordingSegments).toHaveLength(missing);
  });

  test("timed runs track pace against the target", async () => {
    const { clock, session: make } = fixture();
    // Four 4-letter words, 16 characters.
    const script = Script.make({ title: "Cats", body: "Cats like warm milk.", language: "en" });
    const session = make({ script, mode: TakeMode.timed(40) });
    await session.start();
    session.handle({ kind: "final", words: heard("Cats like", 1), at: 2 });

    session.tick(15);
    expect(session.elapsed).toBe(15);
    expect(session.pace).toEqual({ target: 40, expectedElapsed: 20, aheadBy: 5, projectedTotal: 30 });
    session.tick(26);
    expect(session.pace).toEqual({ target: 40, expectedElapsed: 20, aheadBy: -6, projectedTotal: 52 });

    session.handle({ kind: "final", words: heard("warm milk", 27), at: 28 });
    clock.advance(50);
    const result = await session.finish();
    expect(result.report.targetDelta).toBe(10);
    expect(result.mastery.rounds).toBe(1);
  });

  test("a drill runs until three clean passes in a row", async () => {
    const { clock, mastery, session: make } = fixture();
    const session = make({ mode: TakeMode.drill(range(3, 7), 3), streak: 1 });
    await session.start();
    expect(session.liveCursor).toBe(3);

    session.handle({ kind: "final", words: heard("We built", 1), at: 2 });
    expect(session.tokens.slice(3, 7).map((token) => token.status)).toEqual([
      TokenStatus.correct, TokenStatus.correct, TokenStatus.pending, TokenStatus.pending,
    ]);
    session.handle({ kind: "final", words: heard("a coach", 2.5), at: 3 });
    // The pass ends where the last word of the range ends ("coach": 3.0 + 0.4 s).
    expect(session.drill?.passes.length).toBe(1);
    expect(session.drill?.passes[0]?.clean).toBe(true);
    expect(Math.abs((session.drill?.passes[0]?.end ?? 0) - 3.4)).toBeLessThan(1e-9);
    expect(session.drill?.cleanStreak).toBe(1);
    expect(session.liveCursor).toBe(3);
    expect(session.tokens.slice(3, 7).every((token) => token.status.kind === "pending")).toBe(true);

    clock.advance(4);
    session.requestHint();
    expect(session.tokens[3]!.hint).toBe(HintLevel.full);
    session.handle({ kind: "final", words: heard("We built a coach", 5), at: 7 });
    expect(session.drill?.passes.at(-1)?.clean).toBe(false);
    expect(session.tokens[3]!.hint).toBeUndefined();

    session.handle({ kind: "final", words: heard("We build a coach", 8), at: 10 });
    expect(session.drill?.passes.at(-1)?.clean).toBe(false);
    expect(session.drill?.cleanStreak).toBe(0);

    for (const start of [11.0, 14, 17]) {
      session.handle({ kind: "final", words: heard("We built a coach", start), at: start + 2 });
    }
    expect(session.drill?.cleanStreak).toBe(3);
    expect(session.drill?.isComplete).toBe(true);
    expect(session.phase).toBe("listening");

    session.handle({ kind: "final", words: heard("We build a coach", 20), at: 22 });
    expect(session.drill?.passes.length).toBe(7);
    expect(session.drill?.isComplete).toBe(true);

    const result = await session.finish();
    expect(result.mastery).toEqual(mastery(1));
    expect(result.take.drillPasses.map((pass) => pass.clean)).toEqual([true, false, false, true, true, true, false]);
    expect(result.take.outcomes).toEqual(["notReached", "notReached", "notReached", "hintedFull", "missed", "clean", "clean"]);
  });

  test("finishing early leaves unreached words alone", async () => {
    const { session: make } = fixture();
    const session = make({ streak: 1 });
    await session.start();
    session.handle({ kind: "final", words: heard("Hello brave", 1), at: 2 });
    const result = await session.finish();

    expect(result.take.outcomes).toEqual(["clean", "clean", ...Array(5).fill("notReached")]);
    expect(result.mastery.tokens.map((token) => token.cleanStreak)).toEqual([2, 2, 1, 1, 1, 1, 1]);
    expect(result.mastery.tokens.slice(2).every((token) => token.lastOutcome === undefined)).toBe(true);
    expect(result.report.reached).toBe(2.0 / 7.0);
  });

  test("jumping ahead moves the cursor", async () => {
    const { session: make } = fixture();
    const session = make();
    await session.start();
    session.jump(3);
    expect(session.liveCursor).toBe(3);
    session.handle({ kind: "final", words: heard("We built a coach", 1), at: 3 });
    const result = await session.finish();
    expect(result.take.outcomes).toEqual(["missed", "missed", "missed", "clean", "clean", "clean", "clean"]);
  });

  test("a speech failure is reported", async () => {
    const { session: make } = fixture();
    const session = make({ speech: new FakeSpeech(true) });
    await session.start();
    expect(session.phase).toBe("ready");
    expect(session.errorMessage).toBe("Microphone unavailable");
  });
});
