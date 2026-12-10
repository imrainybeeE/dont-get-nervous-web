import { describe, expect, test } from "vitest";
import { FadeSettings, HintSettings, MasterySnapshot, TokenMastery } from "../../src/Memorise/index.ts";
import { RehearsalSession } from "../../src/Rehearsal/RehearsalSession.ts";
import { ManualSessionClock } from "../../src/Rehearsal/SessionClock.ts";
import { TakeMode } from "../../src/RehearsalAnalysis/index.ts";
import { Script, ScriptDocument } from "../../src/ScriptModel/index.ts";
import type { TranscriptEvent } from "../../src/ScriptTracking/index.ts";
import { range } from "../../src/Support/Range.ts";
import { FakeSpeech } from "./Fakes.ts";

/** The session wired to the real tracker instead of the fake one. */
describe("RealTrackerSession", () => {
  const script = Script.make({
    title: "Pitch",
    body: "Good morning judges. Today I want to tell you about a problem every student has.",
    language: "en",
  });

  function makeSession({ mode = TakeMode.fullRun as TakeMode, streak = 2, speech }: { mode?: TakeMode; streak?: number; speech: FakeSpeech }) {
    const document = new ScriptDocument(script);
    return new RehearsalSession({
      script,
      document,
      mode,
      mastery: MasterySnapshot.make({
        revision: document.revision,
        tokens: Array.from({ length: document.tokens.length }, () => TokenMastery.make({ cleanStreak: streak })),
      }),
      fade: FadeSettings.default,
      hints: HintSettings.default,
      speech,
      recordingFileName: undefined,
      contextualStrings: [],
      clock: new ManualSessionClock(),
    });
  }

  function final(text: string, start: number): TranscriptEvent {
    const words = text.split(" ").filter((word) => word.length > 0).map((word, offset) => ({
      text: word, start: start + offset * 0.4, end: start + offset * 0.4 + 0.3, confidence: 0.95,
    }));
    return { kind: "final", words, at: start + words.length * 0.4 };
  }

  test("a run from memory with a restart and a skip", async () => {
    const speech = new FakeSpeech();
    const session = makeSession({ speech });
    await session.start();
    session.handle(final("Good morning judges Today I", 0));
    session.handle(final("Today I want to tell you about a", 3));
    session.handle(final("every student has", 8));
    const result = await session.finish();

    const document = session.document;
    const problem = document.tokens.find((token) => token.text === "problem")!.index;
    expect(result.take.outcomes[problem]).toBe("missed");
    expect(result.take.outcomes.filter((outcome) => outcome === "clean").length).toBe(document.tokens.length - 1);
    expect(result.report.restarts).toBe(1);
    expect(result.report.fromMemory).toBeGreaterThan(0.9);
    expect(result.mastery.tokens[problem]!.cleanStreak).toBe(0);
    expect(result.mastery.tokens[0]!.cleanStreak).toBe(3);
  });

  test("a drill with the real tracker", async () => {
    const speech = new FakeSpeech();
    const session = makeSession({ mode: TakeMode.drill(range(0, 3), 2), speech });
    await session.start();
    session.handle(final("Good morning judges", 0));
    session.handle(final("Good morning judges", 2));
    expect(session.drill?.passes.length).toBe(2);
    expect(session.drill?.isComplete).toBe(true);
    const result = await session.finish();
    expect(result.take.drillPasses.every((pass) => pass.clean)).toBe(true);
  });
});

describe("RecordingSegment", () => {
  /** Each stretch gets its
   *  own recording target. */
  test("resuming records to a new file instead of overwriting", async () => {
    const script = Script.make({ title: "Pitch", body: "Good morning judges.", language: "en" });
    const document = new ScriptDocument(script);
    const speech = new FakeSpeech();
    const session = new RehearsalSession({
      script, document, mode: TakeMode.fullRun, mastery: MasterySnapshot.fresh(document),
      fade: FadeSettings.default, hints: HintSettings.default, speech, recordingFileName: "take-1.m4a", contextualStrings: [],
      clock: new ManualSessionClock(),
    });
    await session.start();
    await session.pause();
    await session.resume();
    const result = await session.finish();
    const targets = speech.requests.map((request) => request.recording);
    expect(targets.length).toBe(2);
    expect(targets[0]).toBeDefined();
    expect(targets[1]).toBeDefined();
    expect(targets[0]).not.toBe(targets[1]);
    expect(result.recordingSegments.length).toBe(2);
    expect(result.take.audioFileName).toBe("take-1.m4a");
  });
});
