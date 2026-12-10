import { describe, expect, test } from "vitest";
import { FadeSettings, HintSettings, MasterySnapshot } from "../../src/Memorise/index.ts";
import { AnswerSession } from "../../src/Rehearsal/AnswerSession.ts";
import { RehearsalSession } from "../../src/Rehearsal/RehearsalSession.ts";
import { ManualSessionClock } from "../../src/Rehearsal/SessionClock.ts";
import { TakeMode } from "../../src/RehearsalAnalysis/index.ts";
import { Script, ScriptDocument } from "../../src/ScriptModel/index.ts";
import type { RecognitionRequest, SpeechSource, TranscriptEvent } from "../../src/ScriptTracking/index.ts";
import { AsyncStream } from "../../src/Support/AsyncStream.ts";
import { range } from "../../src/Support/Range.ts";
import { FakeSpeech, FakeTracker, heard, yieldOnce } from "./Fakes.ts";

function gate() {
  let open = () => {};
  const promise = new Promise<void>((resolve) => { open = resolve; });
  return { promise, open };
}

class ControlledSpeech implements SpeechSource {
  readonly stream = new AsyncStream<TranscriptEvent>();
  readonly connection = gate();
  readonly recording = gate();
  holdStart = false;
  holdStop = false;
  rejectStop = false;
  stops = 0;
  request: RecognitionRequest | undefined;
  #stopping: Promise<void> | undefined;

  start(request: RecognitionRequest): Promise<AsyncStream<TranscriptEvent>> {
    this.request = request;
    return this.holdStart
      ? new Promise((resolve) => { void this.connection.promise.then(() => resolve(this.stream)); })
      : Promise.resolve(this.stream);
  }

  stop(): Promise<void> {
    if (this.#stopping) return this.#stopping;
    this.stops++;
    this.#stopping = (async () => {
      if (this.holdStop) await this.recording.promise;
      await this.request?.recording?.write(new Blob(["recording"]));
      this.stream.continuation.finish();
      if (this.rejectStop) throw new Error("Stop failed");
    })();
    return this.#stopping;
  }
}

class ObservedClock extends ManualSessionClock {
  signals: AbortSignal[] = [];
  override sleep(seconds: number, signal: AbortSignal): Promise<void> {
    this.signals.push(signal);
    return super.sleep(seconds, signal);
  }
}

function fixture(speech: SpeechSource = new FakeSpeech(), mode: TakeMode = TakeMode.fullRun) {
  const script = Script.make({ title: "Pitch", body: "Good morning judges.", language: "en" });
  const document = new ScriptDocument(script);
  const mastery = MasterySnapshot.fresh(document);
  const fade = FadeSettings.make();
  const contextualStrings = ["judges"];
  const clock = new ObservedClock();
  const session = new RehearsalSession({
    script, document, mastery, fade, mode, speech, contextualStrings, clock,
    hints: HintSettings.default, recordingFileName: "take.m4a", tracker: new FakeTracker(document),
  });
  return { session, script, document, mastery, fade, contextualStrings, clock };
}

describe("EdgeCases", () => {
  test("finish at connection resolution stops the late stream", async () => {
    const speech = new ControlledSpeech();
    const { session, clock } = fixture(speech);
    const starting = session.start();
    const finishing = session.finish();
    await starting;
    const result = await finishing;
    const stops = speech.stops;
    await speech.stop(); // Also clean up the unfixed implementation.
    expect(stops).toBe(1);
    expect(clock.signals.every((signal) => signal.aborted)).toBe(true);
    expect(result.take.audioFileName).toBeUndefined();
    expect(result.recordingSegments).toEqual([]);
  });

  test("answer finish at connection resolution stops once", async () => {
    const speech = new FakeSpeech();
    const { script } = fixture();
    const session = new AnswerSession({ script, speech, contextualStrings: [] });
    const starting = session.start();
    const finishing = session.finish();
    await starting;
    expect((await finishing).text).toBe("");
    expect(session.phase).toBe("finished");
    expect(speech.stops).toBe(1);
  });

  test("finish after stream failure waits for recording", async () => {
    const speech = new ControlledSpeech();
    speech.holdStop = true;
    const { session } = fixture(speech);
    await session.start();
    speech.stream.continuation.finish(new Error("Disconnected"));
    const stopping = speech.stop(); // SpeechIO's automatic termination cleanup.
    await yieldOnce();
    expect(session.phase).toBe("paused");
    const finishing = session.finish();
    await yieldOnce();
    const phaseBeforeWrite = session.phase;
    speech.recording.open();
    await stopping;
    const result = await finishing;
    expect(phaseBeforeWrite).toBe("paused");
    expect(result.take.audioFileName).toBe("take.m4a");
    expect(session.errorMessage).toBe("Disconnected");
    expect(await Promise.all(result.recordingSegments.map((blob) => blob.text()))).toEqual(["recording"]);
    expect(speech.stops).toBe(1);
  });

  test("finish during pause waits for recording", async () => {
    const speech = new ControlledSpeech();
    speech.holdStop = true;
    const { session } = fixture(speech);
    await session.start();
    const pausing = session.pause();
    speech.stream.continuation.finish();
    const finishing = session.finish();
    await yieldOnce();
    const phaseBeforeWrite = session.phase;
    speech.recording.open();
    await pausing;
    const result = await finishing;
    expect(phaseBeforeWrite).toBe("paused");
    expect(await Promise.all(result.recordingSegments.map((blob) => blob.text()))).toEqual(["recording"]);
    expect(speech.stops).toBe(1);
  });

  test("finish during pause on connection waits for recording", async () => {
    const speech = new ControlledSpeech();
    speech.holdStart = true;
    speech.holdStop = true;
    const { session } = fixture(speech);
    const starting = session.start();
    await session.pause();
    speech.connection.open();
    await yieldOnce();
    expect(speech.stops).toBe(1);
    const finishing = session.finish();
    await yieldOnce();
    const phaseBeforeWrite = session.phase;
    speech.recording.open();
    await starting;
    const result = await finishing;
    expect(phaseBeforeWrite).not.toBe("finished");
    expect(result.take.audioFileName).toBe("take.m4a");
    expect(await Promise.all(result.recordingSegments.map((blob) => blob.text()))).toEqual(["recording"]);
    expect(speech.stops).toBe(1);
  });

  test("rehearsal finish survives rejected stop", async () => {
    const speech = new ControlledSpeech();
    speech.rejectStop = true;
    const { session } = fixture(speech);
    await session.start();
    session.handle({ kind: "final", words: heard("Good", 0), at: 1 });
    const first = await Promise.allSettled([session.finish()]);
    const second = await Promise.allSettled([session.finish()]);
    expect(first[0]?.status).toBe("fulfilled");
    expect(second).toEqual(first);
    const result = await session.finish();
    expect(session.phase).toBe("finished");
    expect(session.errorMessage).toBe("Stop failed");
    expect(result.take.heardWords.map((word) => word.text)).toEqual(["Good"]);
    expect(result.take.audioFileName).toBe("take.m4a");
    expect(await Promise.all(result.recordingSegments.map((blob) => blob.text()))).toEqual(["recording"]);
    expect(await session.finish()).toEqual(result);
    expect(speech.stops).toBe(1);
  });

  test("answer finish survives rejected stop", async () => {
    const speech = new ControlledSpeech();
    speech.rejectStop = true;
    const { script } = fixture();
    const session = new AnswerSession({ script, speech, contextualStrings: [] });
    await session.start();
    session.handle({ kind: "final", words: heard("Yes", 0), at: 1 });
    const first = await Promise.allSettled([session.finish()]);
    const second = await Promise.allSettled([session.finish()]);
    expect(first[0]?.status).toBe("fulfilled");
    expect(second).toEqual(first);
    expect((await session.finish()).text).toBe("Yes");
    expect(session.errorMessage).toBe("Stop failed");
    expect(session.phase).toBe("finished");
  });

  test("listening observer can finish without leaving a tick task", async () => {
    const { session, clock } = fixture();
    let finishing: ReturnType<RehearsalSession["finish"]> | undefined;
    session.subscribe(() => {
      if (session.phase === "listening" && !finishing) finishing = session.finish();
    });
    await session.start();
    expect(finishing).toBeDefined();
    await finishing;
    expect(session.phase).toBe("finished");
    expect(clock.signals.every((signal) => signal.aborted)).toBe(true);
  });

  test("connection failure observer can immediately retry", async () => {
    class RetrySpeech extends FakeSpeech {
      attempts = 0;
      override async start(request: RecognitionRequest): Promise<AsyncStream<TranscriptEvent>> {
        if (++this.attempts === 1) throw new Error("temporary");
        return super.start(request);
      }
    }
    const speech = new RetrySpeech();
    const { session } = fixture(speech);
    let retry: Promise<void> | undefined;
    session.subscribe(() => {
      if (session.errorMessage === "temporary" && !retry) retry = session.start();
    });
    await session.start();
    await retry;
    const phase = session.phase;
    await session.finish();
    expect(speech.attempts).toBe(2);
    expect(phase).toBe("listening");
  });

  test("failed recording does not advertise an audio file", async () => {
    class FailedRecordingSpeech extends ControlledSpeech {
      override async stop(): Promise<void> {
        this.stream.continuation.finish(new Error("Recording failed"));
      }
    }
    const { session } = fixture(new FailedRecordingSpeech());
    await session.start();
    const result = await session.finish();
    expect(session.errorMessage).toBe("Recording failed");
    expect(result.recordingSegments).toEqual([]);
    expect(result.take.audioFileName).toBeUndefined();
  });

  test("rehearsal finish settles when rejected stop leaves stream open", async () => {
    class RejectingSpeech extends ControlledSpeech {
      override async stop(): Promise<void> { throw new Error("Stop failed"); }
    }
    const speech = new RejectingSpeech();
    const { session } = fixture(speech);
    await session.start();
    session.handle({ kind: "final", words: heard("Good", 0), at: 1 });
    const finishing = Promise.allSettled([session.finish()]);
    await yieldOnce();
    const phase = session.phase;
    speech.stream.continuation.finish(); // Ensure cleanup even on the unfixed implementation.
    const settled = (await finishing)[0];
    expect(settled?.status).toBe("fulfilled");
    if (settled?.status !== "fulfilled") throw new Error("Finish rejected");
    const result = settled.value;
    expect(phase).toBe("finished");
    expect(session.errorMessage).toBe("Stop failed");
    expect(result.take.heardWords.map((word) => word.text)).toEqual(["Good"]);
    expect(result.take.audioFileName).toBeUndefined();
    expect(await session.finish()).toEqual(result);
  });

  test("answer finish settles when rejected stop leaves stream open", async () => {
    class RejectingSpeech extends ControlledSpeech {
      override async stop(): Promise<void> { throw new Error("Stop failed"); }
    }
    const speech = new RejectingSpeech();
    const { script } = fixture();
    const session = new AnswerSession({ script, speech, contextualStrings: [] });
    await session.start();
    session.handle({ kind: "final", words: heard("Yes", 0), at: 1 });
    const finishing = Promise.allSettled([session.finish()]);
    await yieldOnce();
    const phase = session.phase;
    speech.stream.continuation.finish();
    const settled = (await finishing)[0];
    expect(settled?.status).toBe("fulfilled");
    if (settled?.status !== "fulfilled") throw new Error("Finish rejected");
    const answer = settled.value;
    expect(phase).toBe("finished");
    expect(session.errorMessage).toBe("Stop failed");
    expect(answer.text).toBe("Yes");
    expect(await session.finish()).toEqual(answer);
  });

  test("changing an exposed drill pass cannot invalidate its clean streak", async () => {
    const { session } = fixture(new FakeSpeech(), TakeMode.drill(range(0, 3), 1));
    await session.start();
    session.handle({ kind: "final", words: heard("Good morning judges", 0), at: 2 });
    const drill = session.drill!;
    expect(drill.passes[0]?.clean).toBe(true);
    drill.passes[0]!.clean = false;
    const result = await session.finish();
    expect(session.drill?.cleanStreak).toBe(1);
    expect(session.drill?.isComplete).toBe(true);
    expect(result.take.drillPasses[0]?.clean).toBe(true);
  });

  test("rehearsal copies script document and context at construction", async () => {
    const speech = new FakeSpeech();
    const { session, script, document, contextualStrings } = fixture(speech);
    const originalID = script.id;
    script.id = Script.make({ title: "Other", body: "", language: "en" }).id;
    document.tokens[0]!.text = "Changed";
    contextualStrings.push("changed");
    await session.start();
    const result = await session.finish();
    expect(result.take.scriptID).toBe(originalID);
    expect(session.document.tokens[0]!.text).toBe("Good");
    expect(speech.requests[0]?.contextualStrings).toEqual(["judges"]);
  });

  test("rehearsal copies mastery and fade at construction", async () => {
    const { session, mastery, fade } = fixture();
    mastery.tokens[0]!.cleanStreak = 9;
    mastery.tokens[1]!.cleanStreak = 9;
    fade.onMiss = "stepBack";
    await session.start();
    session.handle({ kind: "final", words: heard("Good wrong", 0), at: 1 });
    const result = await session.finish();
    expect(result.mastery.tokens.map((token) => token.cleanStreak)).toEqual([1, 0, 0]);
  });

  test("rehearsal copies mode at construction", async () => {
    const mode = TakeMode.timed(40);
    const speech = new FakeSpeech();
    const { session, mastery, contextualStrings } = fixture(speech, mode);
    Object.assign(mode, { target: 80 });
    mastery.rounds = 99;
    contextualStrings.push("changed");
    await session.start();
    session.tick(1);
    const result = await session.finish();
    expect(session.pace?.target).toBe(40);
    expect(result.take.mode).toEqual(TakeMode.timed(40));
    expect(result.mastery.rounds).toBe(1);
    expect(speech.requests[0]?.contextualStrings).toEqual(["judges"]);
  });

  test("answer retains the displayed confirmed word after caller mutation", async () => {
    const { script } = fixture();
    const session = new AnswerSession({ script, speech: new FakeSpeech(), contextualStrings: [] });
    await session.start();
    const words = heard("original", 0);
    session.handle({ kind: "final", words, at: 1 });
    const displayed = session.transcript;
    words[0]!.text = "changed";
    expect(displayed).toBe("original");
    expect((await session.finish()).text).toBe(displayed);
  });

  test("answer copies context and confirmed and volatile words", async () => {
    const speech = new FakeSpeech();
    const { script } = fixture();
    const contextualStrings = ["judges"];
    const session = new AnswerSession({ script, speech, contextualStrings });
    contextualStrings.push("changed");
    await session.start();
    const words = heard("Yes", 0);
    session.handle({ kind: "final", words, at: 1 });
    words[0]!.text = "No";
    const live = heard("please", 1);
    session.handle({ kind: "volatile", words: live, at: 2 });
    live[0]!.text = "changed";
    session.handle({ kind: "audioLevel", level: 0.5, at: 2 });
    expect(session.transcript).toBe("Yes please");
    expect((await session.finish()).text).toBe("Yes");
    expect(speech.requests[0]?.contextualStrings).toEqual(["judges"]);
  });

  test("rehearsal public state is a value snapshot", async () => {
    const { session } = fixture(new FakeSpeech(), TakeMode.drill(range(0, 3), 2));
    session.script.title = "Changed";
    // The document and live tokens are shared frozen values rather than copies.
    expect(() => { session.document.tokens[0]!.text = "Changed"; }).toThrow(TypeError);
    Object.assign(session.mode, { cleanPassesNeeded: 99 });
    Object.assign(session.drill?.range ?? {}, { upperBound: 1 });
    expect(() => Object.assign(session.tokens[0]!, { visibility: "hidden" })).toThrow(TypeError);
    await session.start();
    session.handle({ kind: "final", words: heard("Good morning judges", 0), at: 2 });
    const result = await session.finish();
    expect(session.script.title).toBe("Pitch");
    expect(session.document.tokens[0]!.text).toBe("Good");
    expect(session.mode).toEqual(TakeMode.drill(range(0, 3), 2));
    expect(session.drill?.range).toEqual(range(0, 3));
    expect(result.take.drillPasses).toHaveLength(1);
    expect(session.tokens[0]?.visibility).toBe("shown");
  });

  test("rehearsal finish returns independent results", async () => {
    const { session } = fixture();
    await session.start();
    session.handle({ kind: "final", words: heard("Good", 0), at: 1 });
    const first = await session.finish();
    const duration = first.take.duration;
    first.take.duration = 99;
    first.take.heardWords[0]!.text = "Changed";
    first.take.startedAt.setTime(0);
    first.mastery.tokens[0]!.cleanStreak = 99;
    first.recordingSegments.length = 0;
    const second = await session.finish();
    expect(second.take.duration).toBe(duration);
    expect(second.take.heardWords[0]?.text).toBe("Good");
    expect(second.take.startedAt.getTime()).not.toBe(0);
    expect(second.mastery.tokens[0]?.cleanStreak).toBe(1);
    expect(second.recordingSegments.map((blob) => blob.size)).toEqual([5]);
  });

  test("answer finish returns independent results", async () => {
    const { script } = fixture();
    const session = new AnswerSession({ script, speech: new FakeSpeech(), contextualStrings: [] });
    await session.start();
    session.handle({ kind: "final", words: heard("Yes", 0), at: 1 });
    const first = await session.finish();
    first.text = "Changed";
    expect((await session.finish()).text).toBe("Yes");
  });
});
