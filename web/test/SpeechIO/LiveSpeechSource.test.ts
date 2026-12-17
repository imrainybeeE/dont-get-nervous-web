import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { RecognitionRequest, RecordingTarget, TranscriptEvent } from "../../src/ScriptTracking/Types.ts";
import type { AsyncStream } from "../../src/Support/AsyncStream.ts";
import { FileSpeechSource } from "../../src/SpeechIO/FileSpeechSource.ts";
import { LiveSpeechSource } from "../../src/SpeechIO/LiveSpeechSource.ts";
import { SpeechIOError, type SpeechIOErrorReason } from "../../src/SpeechIO/SpeechIOError.ts";
import { SpeechModels } from "../../src/SpeechIO/SpeechModels.ts";
import { TakePlayer } from "../../src/SpeechIO/TakePlayer.ts";
import { FakeBrowser, FakeRecognition, type FakeBrowserOptions, namedError } from "./FakeBrowser.ts";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
});
afterEach(() => {
  vi.useRealTimers();
});

async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

function request(overrides: Partial<RecognitionRequest> = {}): RecognitionRequest {
  return { language: "en", localeIdentifier: "en-GB", contextualStrings: ["Aisyah"], ...overrides };
}

interface Collected {
  events: TranscriptEvent[];
  /** Resolves when the stream finishes; rejects with its error. */
  done: Promise<void>;
}

function collect(stream: AsyncStream<TranscriptEvent>): Collected {
  const events: TranscriptEvent[] = [];
  const done = (async () => {
    for await (const event of stream) events.push(event);
  })();
  done.catch(() => {});
  return { events, done };
}

/** The events without audio levels, as text, for compact expectations. */
function transcript(events: TranscriptEvent[]): string[] {
  return events.flatMap((event) => {
    switch (event.kind) {
      case "audioLevel": return [];
      case "ended": return [`ended@${event.at}`];
      default: return [`${event.kind}[${event.words.map((w) => w.text).join(" ")}]@${event.at}`];
    }
  });
}

async function expectReason(promise: Promise<unknown>, reason: SpeechIOErrorReason): Promise<void> {
  const error: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(SpeechIOError);
  expect((error as SpeechIOError).reason).toEqual(reason);
}

async function startLive(options: FakeBrowserOptions = {}, overrides: Partial<RecognitionRequest> = {}, allowCloud = false) {
  const browser = new FakeBrowser(options);
  const source = new LiveSpeechSource({ platform: browser.platform, allowCloud });
  const collected = collect(await source.start(request(overrides)));
  return { browser, source, ...collected };
}

function expectReleased(browser: FakeBrowser): void {
  for (const stream of browser.streams) expect(stream.track.stopped).toBe(true);
  for (const context of browser.contexts) expect(context.closed).toBe(true);
  for (const recorder of browser.recorders) expect(recorder.state).toBe("inactive");
}

function recordingTarget(log: string[] = []): RecordingTarget & { written: Blob[] } {
  const written: Blob[] = [];
  return {
    written,
    write: async (audio) => {
      log.push("write");
      written.push(audio);
    },
  };
}

describe("LiveSpeechSource events", () => {
  test("interim results become volatile events, final results confirm them, and ended comes last", async () => {
    const { browser, source, events, done } = await startLive();
    const r = browser.recognition;
    expect(r.lang).toBe("en-GB");
    expect(r.continuous).toBe(true);
    expect(r.interimResults).toBe(true);
    expect(r.phrases).toEqual([{ phrase: "Aisyah" }]);
    expect(r.startedWith).toBe(browser.streams[0]?.track);

    browser.now = 1;
    r.results([{ transcript: "Good morning" }]);
    browser.now = 2;
    r.results([{ transcript: "Good morning judges", isFinal: true, confidence: 0.9 }]);
    browser.now = 2.5;
    r.results([{ transcript: "Good morning judges", isFinal: true, confidence: 0.9 }, { transcript: " today" }]);
    browser.now = 2.75;
    r.results([{ transcript: "Good morning judges", isFinal: true, confidence: 0.9 }, { transcript: " today" }]);
    browser.now = 3;
    r.results([
      { transcript: "Good morning judges", isFinal: true, confidence: 0.9 },
      { transcript: " today I", isFinal: true },
    ]);
    browser.now = 4;
    await source.stop();
    await done;

    expect(transcript(events)).toEqual([
      "volatile[Good morning]@1",
      "volatile[]@2",
      "final[Good morning judges]@2",
      "volatile[today]@2.5",
      "volatile[]@3",
      "final[today I]@3",
      "ended@4",
    ]);
    const finals = events.filter((e) => e.kind === "final");
    // Untimed words take the time they first appeared, and "judges", which no interim result showed, comes after.
    expect(finals[0]?.words).toEqual([
      { text: "Good", confidence: 0.9, start: 1, end: 1 }, { text: "morning", confidence: 0.9, start: 1, end: 1.5 },
      { text: "judges", confidence: 0.9, start: 1.5, end: 2 },
    ]);
    expect(finals[1]?.words[0]?.confidence).toBeUndefined();
    expect(events.filter((e) => e.kind === "volatile").every((e) => e.words.every((w) => w.confidence === undefined))).toBe(true);
  });

  test("a final that leaves fewer live words clears the rest, and interim words removed by the browser are cleared", async () => {
    const { browser, source, events, done } = await startLive();
    const r = browser.recognition;
    r.results([{ transcript: "good morning judges" }]);
    r.results([{ transcript: "good morning", isFinal: true }]);
    r.results([{ transcript: "good morning", isFinal: true }, { transcript: " today" }]);
    r.results([{ transcript: "good morning", isFinal: true }], 1);
    await source.stop();
    await done;
    expect(transcript(events)).toEqual([
      "volatile[good morning judges]@0",
      // Withdraw the whole obsolete hypothesis before publishing the final.
      "volatile[]@0",
      "final[good morning]@0",
      "volatile[today]@0",
      "volatile[]@0",
      "ended@0",
    ]);
  });

  test("result times come from speechEndTime on the session's timeline when the browser reports it", async () => {
    const browser = new FakeBrowser();
    browser.now = 100;
    const source = new LiveSpeechSource({ platform: browser.platform });
    const { events, done } = collect(await source.start(request()));
    browser.now = 103;
    browser.recognition.results([{ transcript: "hello", isFinal: true, speechEndTime: 1.25 }]);
    await source.stop();
    await done;
    expect(transcript(events)).toEqual(["final[hello]@1.25", "ended@3"]);
  });

  test("without result times, a final's words take the times they first appeared in interim results", async () => {
    const { browser, source, events, done } = await startLive();
    const r = browser.recognition;
    browser.now = 1;
    r.results([{ transcript: "good" }]);
    browser.now = 2.5;
    r.results([{ transcript: "good morning" }]);
    browser.now = 4;
    r.results([{ transcript: "good morning judges" }]);
    browser.now = 6;
    r.results([{ transcript: "good morning judges", isFinal: true }]);
    await source.stop();
    await done;
    const final = events.find((event) => event.kind === "final");
    expect(final).toEqual({ kind: "final", at: 6, words: [
      { text: "good", start: 1, end: 2.5 }, { text: "morning", start: 2.5, end: 4 }, { text: "judges", start: 4, end: 6 },
    ] });
  });

  test("a session that ends by itself is restarted and the take timeline continues", async () => {
    const { browser, source, events, done } = await startLive();
    const first = browser.recognition;
    browser.now = 1;
    first.results([{ transcript: "Good morning" }]);
    browser.now = 6;
    first.error("no-speech");
    first.end();

    const second = browser.recognition;
    expect(second).not.toBe(first);
    expect(second.started).toBe(true);
    expect(second.startedWith).toBe(browser.streams[0]?.track);
    expect(second.processLocally).toBe(true);
    expect(second.phrases).toEqual([{ phrase: "Aisyah" }]);

    browser.now = 8;
    second.results([{ transcript: "Good morning judges", isFinal: true, speechEndTime: 1.5 }]);
    // A late event from the old session is ignored.
    first.results([{ transcript: "stale", isFinal: true }]);
    browser.now = 9;
    second.results([{ transcript: "Good morning judges", isFinal: true }, { transcript: " today" }]);
    browser.now = 10;
    await source.stop();
    await done;

    expect(transcript(events)).toEqual([
      "volatile[Good morning]@1",
      // The unconfirmed live words of the ended session are withdrawn.
      "volatile[]@6",
      "final[Good morning judges]@7.5",
      "volatile[today]@9",
      "volatile[]@10",
      "ended@10",
    ]);
  });

  test("stop lets the recogniser deliver its last words before ended, then releases everything", async () => {
    const { browser, source, events, done } = await startLive();
    const r = browser.recognition;
    browser.now = 1;
    r.results([{ transcript: "thank you" }]);
    r.onStop = () =>
      queueMicrotask(() => {
        r.results([{ transcript: "thank you", isFinal: true }]);
        r.end();
      });
    browser.now = 2;
    await source.stop();
    await done;
    expect(r.stopCalls).toBe(1);
    expect(r.abortCalls).toBe(0);
    expect(transcript(events)).toEqual(["volatile[thank you]@1", "volatile[]@2", "final[thank you]@2", "ended@2"]);
    expectReleased(browser);
    expect(browser.recognitions).toHaveLength(1);
  });

  test("stop gives up waiting for a recogniser that never ends", async () => {
    const { browser, source, events, done } = await startLive();
    const r = browser.recognition;
    r.onStop = undefined;
    const stopping = source.stop();
    await vi.advanceTimersByTimeAsync(3000);
    await stopping;
    await expectReason(done, { kind: "recognizer", message: "Speech recognition timed out; transcription may be incomplete." });
    expect(r.abortCalls).toBe(1);
    expect(transcript(events)).toEqual([]);
    expectReleased(browser);
  });

  test("audio levels come from the analyser about ten times a second", async () => {
    const { browser, source, events, done } = await startLive();
    const context = browser.contexts[0];
    if (!context) throw new Error("no audio context");
    context.analyser.amplitude = 0.1;
    browser.now = 0.1;
    await vi.advanceTimersByTimeAsync(100);
    browser.now = 0.2;
    await vi.advanceTimersByTimeAsync(100);
    await source.stop();
    await vi.advanceTimersByTimeAsync(500);
    await done;
    const levels = events.filter((e) => e.kind === "audioLevel");
    expect(levels.map((e) => e.at)).toEqual([0.1, 0.2]);
    // 0.1 RMS is -20 dBFS: 0.6 on the -50 to 0 scale.
    for (const level of levels) expect(level.level).toBeCloseTo(0.6);
    expect(events.at(-1)?.kind).toBe("ended");
  });
});

describe("LiveSpeechSource on-device rule", () => {
  test("an installed on-device language runs locally", async () => {
    const { browser, source, done } = await startLive({}, {}, true);
    expect(browser.availabilityQueries[0]).toEqual({ langs: ["en-GB"], processLocally: true });
    expect(browser.recognition.processLocally).toBe(true);
    expect(browser.recognition.phrases).toEqual([{ phrase: "Aisyah" }]);
    expect(source.captureStatus).not.toHaveProperty("contextualPhrasesWithheld");
    await source.stop();
    await done;
  });

  test("a downloadable language needs installing first, unless the cloud is allowed", async () => {
    const browser = new FakeBrowser({ onDevice: { "en-GB": "downloadable" } });
    const source = new LiveSpeechSource({ platform: browser.platform });
    await expectReason(source.start(request()), { kind: "modelNotInstalled", locale: "en-GB" });
    expect(browser.recognitions).toHaveLength(0);
    expectReleased(browser);

    expect(await SpeechModels.status(request(), browser.platform)).toBe("notYetChecked");
    const progress: number[] = [];
    await SpeechModels.install(request(), (p) => progress.push(p), browser.platform);
    expect(browser.installs).toEqual([{ langs: ["en-GB"], processLocally: true }]);
    expect(progress).toEqual([0, 1]);
    expect(await SpeechModels.status(request(), browser.platform)).toBe("installed");

    const { done } = collect(await source.start(request()));
    expect(browser.recognition.processLocally).toBe(true);
    await source.stop();
    await done;
  });

  test("a downloadable language with allowCloud runs in the cloud", async () => {
    const { browser, source, done } = await startLive({ onDevice: { "en-GB": "downloadable" } }, {}, true);
    expect(browser.recognition.processLocally).toBe(false);
    expect(browser.recognition.phrases).toEqual([]);
    expect(source.captureStatus).toMatchObject({ contextualPhrasesWithheld: true });
    await source.stop();
    await done;
  });

  test("a rejected local capability query permits only consented cloud audio", async () => {
    const browser = new FakeBrowser();
    const recognition = browser.platform.recognition!;
    recognition.available = vi.fn(async options => {
      if (options.processLocally) throw namedError("NotAllowedError");
      return "available" as const;
    });
    const makePhrase = vi.fn(browser.platform.makePhrase);
    let consent: "notAsked" | "onDeviceOnly" | "allowed" = "notAsked";
    const source = new LiveSpeechSource({ platform: { ...browser.platform, makePhrase }, speechConsent: async () => consent });
    await expectReason(source.start(request()), { kind: "needsConsent", locale: "en-GB" });
    expect(browser.streams).toHaveLength(0);
    expect(source.captureStatus).not.toHaveProperty("contextualPhrasesWithheld");
    consent = "onDeviceOnly";
    await expectReason(source.start(request()), { kind: "onDeviceUnavailable", locale: "en-GB" });
    expect(browser.recognitions).toHaveLength(0);
    consent = "allowed";
    const { done } = collect(await source.start(request()));
    expect(browser.recognition.processLocally).toBe(false);
    expect(browser.recognition.phrases).toEqual([]);
    expect(makePhrase).not.toHaveBeenCalled();
    expect(source.captureStatus.contextualPhrasesWithheld).toBe(true);
    await source.stop();
    await done;
  });

  test("a recogniser that cannot enable local processing fails closed even with cloud permission", async () => {
    const browser = new FakeBrowser();
    const BrokenLocal = class extends FakeRecognition {
      static async available() { return "available" as const; }
      constructor() {
        super(browser);
        Object.defineProperty(this, "processLocally", { get: () => false, set: () => {} });
      }
    };
    const makePhrase = vi.fn(browser.platform.makePhrase);
    const source = new LiveSpeechSource({ platform: { ...browser.platform, recognition: BrokenLocal, makePhrase }, allowCloud: true });
    await expectReason(source.start(request()), { kind: "onDeviceUnavailable", locale: "en-GB" });
    expect(browser.recognition.started).toBe(false);
    expect(makePhrase).not.toHaveBeenCalled();
    expectReleased(browser);
  });

  test("a cloud-only language starts only with allowCloud", async () => {
    const options: FakeBrowserOptions = { onDevice: {}, cloud: ["ms-MY"] };
    const browser = new FakeBrowser(options);
    const ms = request({ language: "ms", localeIdentifier: "ms-MY" });
    expect(await SpeechModels.status(ms, browser.platform)).toBe("cloudOnly");
    await expectReason(new LiveSpeechSource({ platform: browser.platform }).start(ms), { kind: "onDeviceUnavailable", locale: "ms-MY" });
    expectReleased(browser);
    expect(browser.recognitions).toHaveLength(0);

    const { browser: cloud, source, done } = await startLive(options, { language: "ms", localeIdentifier: "ms-MY" }, true);
    expect(cloud.recognition.processLocally).toBe(false);
    expect(cloud.recognition.started).toBe(true);
    expect(cloud.recognition.phrases).toEqual([]);
    expect(source.captureStatus.contextualPhrasesWithheld).toBe(true);
    await source.stop();
    await done;
  });

  test("a language neither on-device nor in the cloud is unsupported", async () => {
    const browser = new FakeBrowser({ onDevice: {}, cloud: [] });
    expect(await SpeechModels.status(request(), browser.platform)).toBe("unsupportedLocale");
    await expectReason(new LiveSpeechSource({ platform: browser.platform, allowCloud: true }).start(request()), {
      kind: "unsupportedLocale",
      locale: "en-GB",
    });
    expectReleased(browser);
  });

  test("a browser without the availability API is treated as cloud-only", async () => {
    const options: FakeBrowserOptions = { noAvailabilityAPI: true, supportsAudioTrack: false };
    const browser = new FakeBrowser(options);
    expect(await SpeechModels.status(request(), browser.platform)).toBe("cloudOnly");
    await expectReason(new LiveSpeechSource({ platform: browser.platform }).start(request()), { kind: "onDeviceUnavailable", locale: "en-GB" });
    await expectReason(SpeechModels.install(request(), () => {}, browser.platform), { kind: "onDeviceUnavailable", locale: "en-GB" });

    const { browser: cloud, source, done } = await startLive(options, {}, true);
    expect(cloud.recognition.processLocally).toBe(false);
    // Without track support the recogniser opens the microphone itself.
    expect(cloud.recognition.started).toBe(true);
    expect(cloud.recognition.startedWith).toBeUndefined();
    await source.stop();
    await done;
  });

  test("a browser without speech recognition says so", async () => {
    const browser = new FakeBrowser({ noRecognizer: true });
    expect(await SpeechModels.status(request(), browser.platform)).toBe("noRecognizer");
    await expectReason(new LiveSpeechSource({ platform: browser.platform, allowCloud: true }).start(request()), { kind: "noRecognizer" });
    expectReleased(browser);
  });

  test("an on-device session the browser refuses ends the take as on-device unavailable", async () => {
    const { browser, done } = await startLive();
    browser.recognition.error("service-not-allowed");
    await expectReason(done, { kind: "onDeviceUnavailable", locale: "en-GB" });
    await settle();
    expectReleased(browser);
  });

  test("an install the browser declines is reported", async () => {
    const browser = new FakeBrowser({ onDevice: { "en-GB": "downloadable" } });
    browser.installResult = false;
    const progress: number[] = [];
    await expectReason(SpeechModels.install(request(), (p) => progress.push(p), browser.platform), {
      kind: "recognizer",
      message: "Could not install the en-GB speech model.",
    });
    expect(progress).toEqual([0]);
  });
});

describe("LiveSpeechSource recording", () => {
  test("the take's recording goes to the target before ended", async () => {
    const log: string[] = [];
    const target = recordingTarget(log);
    const { browser, source, events, done } = await startLive({}, { recording: target });
    expect(browser.recorders[0]?.mimeType).toBe("audio/mp4;codecs=mp4a.40.2");
    expect(browser.recorders[0]?.state).toBe("recording");
    browser.now = 5;
    await source.stop();
    log.push("stopped");
    await done;
    expect(log).toEqual(["write", "stopped"]);
    expect(target.written).toHaveLength(1);
    expect(target.written[0]?.type).toBe("audio/mp4;codecs=mp4a.40.2");
    expect(await target.written[0]?.text()).toBe("take audio");
    expect(transcript(events)).toEqual(["ended@5"]);
  });

  test("a recording that cannot be saved ends the stream with an error instead of ended", async () => {
    const target: RecordingTarget = { write: () => Promise.reject(new Error("disk full")) };
    const { source, events, done } = await startLive({}, { recording: target });
    await source.stop();
    await expectReason(done, { kind: "audioEngine", message: "Could not save the recording: disk full" });
    expect(events.some((e) => e.kind === "ended")).toBe(false);
  });

  test("a recorder error is reported while transcription continues", async () => {
    const target = recordingTarget();
    const { browser, source, done } = await startLive({}, { recording: target });
    browser.recorders[0]?.fail("encoder crashed");
    expect(source.recordingError?.reason).toEqual({ kind: "audioEngine", message: "Recording failed: encoder crashed" });
    await source.stop();
    await done;
    expect(target.written).toHaveLength(0);
  });

  test("no recording is made without a target", async () => {
    const { browser, source, done } = await startLive();
    expect(browser.recorders).toHaveLength(0);
    await source.stop();
    await done;
  });
});

describe("LiveSpeechSource failures release everything", () => {
  test("permission denied", async () => {
    const browser = new FakeBrowser();
    browser.microphoneError = namedError("NotAllowedError");
    await expectReason(new LiveSpeechSource({ platform: browser.platform }).start(request()), { kind: "microphonePermissionDenied" });
    expect(browser.recognitions).toHaveLength(0);
    expect(browser.contexts).toHaveLength(0);
  });

  test("no microphone", async () => {
    const browser = new FakeBrowser();
    browser.microphoneError = namedError("NotFoundError");
    await expectReason(new LiveSpeechSource({ platform: browser.platform }).start(request()), {
      kind: "audioEngine",
      message: "No microphone is available.",
    });
  });

  test("the recogniser refuses to start", async () => {
    const browser = new FakeBrowser();
    browser.startError = namedError("InvalidStateError");
    const target = recordingTarget();
    const source = new LiveSpeechSource({ platform: browser.platform });
    await expectReason(source.start(request({ recording: target })), {
      kind: "recognizer",
      message: "Could not start speech recognition: InvalidStateError",
    });
    await settle();
    expectReleased(browser);
    expect(browser.recorders).toHaveLength(1);
    expect(target.written).toHaveLength(0);
    // A failed start leaves the source ready to try again.
    browser.startError = undefined;
    const { done } = collect(await source.start(request()));
    await source.stop();
    await done;
  });

  test("the browser cannot record", async () => {
    const browser = new FakeBrowser({ recordableTypes: [] });
    const source = new LiveSpeechSource({ platform: browser.platform });
    const { done } = collect(await source.start(request({ recording: recordingTarget() })));
    expect(source.recordingError?.reason).toEqual({ kind: "audioEngine", message: "This browser cannot record audio." });
    await source.stop();
    await done;
    expectReleased(browser);
    expect(browser.recognitions).toHaveLength(1);
  });

  test("a recogniser error during the take ends the stream and still saves the recording", async () => {
    const target = recordingTarget();
    const { browser, events, done } = await startLive({}, { recording: target });
    browser.recognition.results([{ transcript: "hello", isFinal: true }]);
    browser.recognition.error("network");
    await expectReason(done, { kind: "recognizer", message: "Speech recognition lost its network connection" });
    await settle();
    expect(transcript(events)).toEqual(["final[hello]@0"]);
    expect(browser.recognition.abortCalls).toBe(1);
    expectReleased(browser);
    expect(target.written).toHaveLength(1);
  });

  test("microphone permission revoked during the take", async () => {
    const { browser, done } = await startLive();
    browser.recognition.error("not-allowed");
    await expectReason(done, { kind: "microphonePermissionDenied" });
    await settle();
    expectReleased(browser);
  });

  test("the microphone is disconnected", async () => {
    const { browser, done } = await startLive();
    browser.streams[0]?.track.onended?.();
    await expectReason(done, { kind: "audioEngine", message: "The microphone was disconnected." });
    await settle();
    expectReleased(browser);
  });

  test("a recogniser that keeps stopping at once", async () => {
    const { browser, done } = await startLive();
    for (let i = 0; i < 3; i += 1) browser.recognition.end();
    await expectReason(done, { kind: "recognizer", message: "Speech recognition keeps stopping." });
    await settle();
    expect(browser.recognitions).toHaveLength(3);
    expectReleased(browser);
  });

  test("the listener stops reading", async () => {
    const browser = new FakeBrowser();
    const source = new LiveSpeechSource({ platform: browser.platform });
    const stream = await source.start(request());
    browser.recognition.results([{ transcript: "hello" }]);
    for await (const event of stream) {
      expect(event.kind).toBe("volatile");
      break;
    }
    await settle();
    expectReleased(browser);
  });

  test("starting twice", async () => {
    const { browser, source, done } = await startLive();
    await expectReason(source.start(request()), { kind: "audioEngine", message: "Already listening." });
    expect(browser.streams).toHaveLength(1);
    await source.stop();
    await done;
  });

  test("a recogniser without contextual biasing is retried without phrases", async () => {
    const { browser, source, events, done } = await startLive();
    const first = browser.recognition;
    first.error("phrases-not-supported");
    const second = browser.recognition;
    expect(second).not.toBe(first);
    expect(second.phrases).toEqual([]);
    expect(second.started).toBe(true);
    second.results([{ transcript: "hello", isFinal: true }]);
    await source.stop();
    await done;
    expect(transcript(events)).toEqual(["final[hello]@0", "ended@0"]);
  });
});

describe("FileSpeechSource", () => {
  const file = new Blob(["tone:2"], { type: "audio/mp4" });

  test("plays the file into the recogniser's track and ends at the file's length", async () => {
    const browser = new FakeBrowser();
    const source = new FileSpeechSource(file, { platform: browser.platform });
    const { events, done } = collect(await source.start(request()));
    const context = browser.contexts[0];
    if (!context) throw new Error("no audio context");
    expect(browser.recognition.startedWith).toBe(context.destinationStream.track);
    expect(browser.recognition.phrases).toEqual([{ phrase: "Aisyah" }]);
    expect(context.sources[0]?.started).toBe(true);
    context.currentTime = 1.5;
    browser.recognition.results([{ transcript: "Good morning", isFinal: true }]);
    context.sources[0]?.onended?.();
    await done;
    expect(transcript(events)).toEqual(["final[Good morning]@1.5", "ended@2"]);
    expect(context.closed).toBe(true);
  });

  test("cloud file recognition sends no contextual phrases", async () => {
    const browser = new FakeBrowser({ onDevice: {} });
    await expectReason(new FileSpeechSource(file, { platform: browser.platform }).start(request()), { kind: "onDeviceUnavailable", locale: "en-GB" });
    expect(browser.recognitions).toHaveLength(0);
    const source = new FileSpeechSource(file, { platform: browser.platform, allowCloud: true });
    const { done } = collect(await source.start(request()));
    expect(browser.recognition.processLocally).toBe(false);
    expect(browser.recognition.phrases).toEqual([]);
    await source.stop();
    await expectReason(done, { kind: "recognizer", message: "Transcription was cancelled." });
  });

  test("cloud file recognition after a rejected local capability query never constructs phrases", async () => {
    const browser = new FakeBrowser();
    browser.platform.recognition!.available = async options => {
      if (options.processLocally) throw namedError("NotAllowedError");
      return "available";
    };
    const makePhrase = vi.fn(browser.platform.makePhrase);
    const source = new FileSpeechSource(file, { platform: { ...browser.platform, makePhrase }, allowCloud: true });
    const { done } = collect(await source.start(request()));
    expect(browser.recognition.started).toBe(true);
    expect(browser.recognition.phrases).toEqual([]);
    expect(makePhrase).not.toHaveBeenCalled();
    await source.stop();
    await expectReason(done, { kind: "recognizer", message: "Transcription was cancelled." });
  });

  test("a browser that cannot recognise a track cannot transcribe a file", async () => {
    const browser = new FakeBrowser({ supportsAudioTrack: false });
    await expectReason(new FileSpeechSource(file, { platform: browser.platform }).start(request()), {
      kind: "unsupported",
      message: "This browser can transcribe the microphone but not an audio file.",
    });
    expect(browser.contexts).toHaveLength(0);
  });

  test("an unreadable file is reported and released", async () => {
    const browser = new FakeBrowser();
    const start = new FileSpeechSource(new Blob(["junk"]), { platform: browser.platform }).start(request());
    await expectReason(start, { kind: "undecodableRecording", message: "This browser cannot decode the recording. Its audio format may be unsupported, or the file may be damaged. (EncodingError: unable to decode audio data)" });
    expect(browser.contexts[0]?.closed).toBe(true);
    expect(browser.recognitions).toHaveLength(0);
  });

  test("stop cancels the transcription", async () => {
    const browser = new FakeBrowser();
    const source = new FileSpeechSource(file, { platform: browser.platform });
    const { done } = collect(await source.start(request()));
    await source.stop();
    await expectReason(done, { kind: "recognizer", message: "Transcription was cancelled." });
    expect(browser.recognition.abortCalls).toBe(1);
    expect(browser.contexts[0]?.sources[0]?.stopped).toBe(true);
    expect(browser.contexts[0]?.closed).toBe(true);
  });
});

describe("TakePlayer", () => {
  test("plays from a time and pauses at the end of the range", async () => {
    const browser = new FakeBrowser();
    const player = await TakePlayer.load(new Blob(["tone:2"]), browser.platform);
    const element = browser.elements[0];
    if (!element) throw new Error("no audio element");
    let changes = 0;
    player.subscribe(() => (changes += 1));
    expect(player.duration).toBe(2);
    player.play(0.5, 1);
    expect(player.isPlaying).toBe(true);
    expect(element.currentTime).toBe(0.5);
    expect(element.playing).toBe(true);
    element.currentTime = 1;
    await vi.advanceTimersByTimeAsync(500);
    expect(player.isPlaying).toBe(false);
    expect(element.playing).toBe(false);
    expect(changes).toBe(2);
    player.play(5);
    expect(element.currentTime).toBe(2);
    element.onended?.();
    expect(player.isPlaying).toBe(false);
    player.close();
    expect(browser.revoked).toHaveLength(1);
  });

  test("a recording without a duration in its header is measured by decoding", async () => {
    const browser = new FakeBrowser({ elementDuration: Number.POSITIVE_INFINITY });
    const player = await TakePlayer.load(new Blob(["tone:3"]), browser.platform);
    expect(player.duration).toBeCloseTo(3);
  });
});
