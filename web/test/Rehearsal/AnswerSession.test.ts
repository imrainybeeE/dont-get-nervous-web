import { describe, expect, test } from "vitest";
import { JudgeAnswer } from "../../src/CoachAgent/index.ts";
import { AnswerSession } from "../../src/Rehearsal/AnswerSession.ts";
import { Script } from "../../src/ScriptModel/index.ts";
import { LiveSpeechSource } from "../../src/SpeechIO/index.ts";
import type { RecognitionRequest, SpeechSource, TranscriptEvent } from "../../src/ScriptTracking/index.ts";
import { AsyncStream } from "../../src/Support/AsyncStream.ts";
import { FakeBrowser } from "../SpeechIO/FakeBrowser.ts";
import { FakeSpeech, heard, yieldOnce } from "./Fakes.ts";

describe("AnswerSession", () => {
  const english = Script.make({ title: "Pitch", body: "Good morning judges.", language: "en" });

  test("confirmed words make the answer and are measured", async () => {
    const speech = new FakeSpeech();
    const session = new AnswerSession({ script: english, speech, contextualStrings: ["refill"] });
    await session.start();
    expect(speech.requests[0]?.contextualStrings).toEqual(["refill"]);
    expect(speech.requests[0]?.recording).toBeUndefined();

    session.handle({ kind: "final", words: heard("Because um students", 1.0), at: 2.4 });
    session.handle({ kind: "volatile", words: [{ text: "save" }], at: 2.6 });
    expect(session.transcript).toBe("Because um students save");
    session.handle({ kind: "final", words: heard("save bottles", 4.0), at: 4.9 });

    const answer = await session.finish();
    expect(answer.text).toBe("Because um students save bottles");
    expect(Math.abs(answer.duration - 3.9)).toBeLessThan(0.001);
    expect(answer.fillerCount).toBe(1);
    expect(Math.abs((answer.longestPause ?? 0) - 1.6)).toBeLessThan(0.001);
    expect(session.phase).toBe("finished");
    expect(session.transcript).toBe(answer.text);
    expect(await session.finish()).toEqual(answer);
    expect(speech.stops).toBe(1);
  });

  test("Mandarin is joined without spaces", async () => {
    const session = new AnswerSession({
      script: Script.make({ title: "演讲", body: "大家好。", language: "zh" }), speech: new FakeSpeech(), contextualStrings: [],
    });
    await session.start();
    session.handle({ kind: "final", words: [{ text: "因为" }, { text: "塑料" }], at: 1 });
    expect((await session.finish()).text).toBe("因为塑料");
  });

  /** Malay's recogniser gives no word times: the answer runs from when words were first heard to the last confirmed
   *  result, not to when the student pressed Done. */
  test("untimed words are timed from first heard to last confirmed", async () => {
    const session = new AnswerSession({
      script: Script.make({ title: "Ucapan", body: "Selamat pagi.", language: "ms" }), speech: new FakeSpeech(), contextualStrings: [],
    });
    await session.start();
    session.handle({ kind: "audioLevel", level: 0.1, at: 0.5 });
    session.handle({ kind: "volatile", words: [{ text: "kerana" }], at: 1.0 });
    session.handle({ kind: "final", words: [{ text: "kerana" }, { text: "plastik" }], at: 4.2 });
    session.handle({ kind: "audioLevel", level: 0.01, at: 30 });
    const answer = await session.finish();
    expect(Math.abs(answer.duration - 3.2)).toBeLessThan(0.001);
    expect(answer.longestPause).toBeUndefined();
  });

  /** Done pressed while the microphone was still connecting: once it connects, it's stopped straight away. */
  test("finishing while the microphone connects stops it", async () => {
    const speech = new GatedAnswerSpeech();
    const session = new AnswerSession({ script: english, speech, contextualStrings: [] });
    const starting = session.start();
    while (!speech.waiting) await yieldOnce();
    const answer = await session.finish();
    expect(JudgeAnswer.isEmpty(answer)).toBe(true);
    speech.open();
    await starting;
    expect(speech.running).toBe(false);
    expect(session.phase).toBe("finished");
  });

  test("nothing said is an empty answer", async () => {
    const session = new AnswerSession({ script: english, speech: new FakeSpeech(), contextualStrings: [] });
    await session.start();
    const answer = await session.finish();
    expect(JudgeAnswer.isEmpty(answer)).toBe(true);
    expect(answer.duration).toBe(0);
  });

  test("recognizer interruption preserves the last visible answer", async () => {
    const browser = new FakeBrowser({ onDevice: { [english.localeIdentifier]: "available" } });
    const speech = new LiveSpeechSource({ platform: browser.platform });
    const session = new AnswerSession({ script: english, speech, contextualStrings: [] });
    await session.start();
    browser.recognition.results([{ transcript: "Because", isFinal: true }, { transcript: " students care" }]);
    await yieldOnce();
    expect(session.transcript).toBe("Because students care");
    browser.recognition.error("network");
    await speech.stop();
    await yieldOnce();
    expect(session.errorMessage).toMatch(/network connection/);
    expect(session.phase).toBe("paused");
    expect(session.transcript).toBe("Because students care");
    const answer = await session.finish();
    expect(answer.text).toBe("Because students care");
  });

  test("premature end without a final result preserves the visible answer", async () => {
    const speech = new FakeSpeech();
    const session = new AnswerSession({ script: english, speech, contextualStrings: [] });
    await session.start();
    speech.send({ kind: "volatile", words: [{ text: "Because" }], at: 1 });
    await yieldOnce();
    expect(session.transcript).toBe("Because");
    await speech.stop();
    await yieldOnce();
    expect(session.phase).toBe("paused");
    expect(session.transcript).toBe("Because");
    expect((await session.finish()).text).toBe("Because");
  });

  test("normal recognition shutdown does not promote provisional words", async () => {
    const browser = new FakeBrowser({ onDevice: { [english.localeIdentifier]: "available" } });
    const speech = new LiveSpeechSource({ platform: browser.platform });
    const session = new AnswerSession({ script: english, speech, contextualStrings: [] });
    await session.start();
    browser.recognition.results([{ transcript: "Because", isFinal: true }, { transcript: " students care" }]);
    await yieldOnce();
    expect(session.transcript).toBe("Because students care");
    expect((await session.finish()).text).toBe("Because");
  });
  test("a stream that closes without ended keeps the visible answer", async () => {
    const stream = new AsyncStream<TranscriptEvent>();
    const speech: SpeechSource = { start: async () => stream, stop: async () => {} };
    const session = new AnswerSession({ script: english, speech, contextualStrings: [] });
    await session.start();
    stream.continuation.yield({ kind: "volatile", words: [{ text: "Because" }], at: 1 });
    await yieldOnce();
    stream.continuation.finish();
    await yieldOnce();
    expect(session.phase).toBe("paused");
    expect((await session.finish()).text).toBe("Because");
  });
  test("a failed stop keeps the visible answer", async () => {
    const stream = new AsyncStream<TranscriptEvent>();
    const speech: SpeechSource = { start: async () => stream, stop: async () => { throw new Error("Stop failed"); } };
    const session = new AnswerSession({ script: english, speech, contextualStrings: [] });
    await session.start();
    stream.continuation.yield({ kind: "volatile", words: [{ text: "Because" }], at: 1 });
    await yieldOnce();
    expect((await session.finish()).text).toBe("Because");
    expect(session.errorMessage).toBe("Stop failed");
  });

  test("a microphone that fails to start is reported", async () => {
    const session = new AnswerSession({ script: english, speech: new FakeSpeech(true), contextualStrings: [] });
    await session.start();
    expect(session.errorMessage).toBe("Microphone unavailable");
    expect(session.phase).toBe("ready");
  });
});

/** A speech source whose `start` waits until `open()`, like the microphone asking for permission; `stop` does nothing
 *  until it is running, like the real one. */
class GatedAnswerSpeech implements SpeechSource {
  #gate: (() => void) | undefined;
  running = false;
  waiting = false;

  async start(_request: RecognitionRequest): Promise<AsyncStream<TranscriptEvent>> {
    await new Promise<void>((resolve) => {
      this.#gate = resolve;
      this.waiting = true;
    });
    this.running = true;
    return new AsyncStream<TranscriptEvent>();
  }

  open(): void {
    this.#gate?.();
  }

  async stop(): Promise<void> {
    this.running = false;
  }
}
