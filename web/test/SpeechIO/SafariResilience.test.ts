import { afterEach, expect, test, vi } from "vitest";
import { LiveSpeechSource } from "../../src/SpeechIO/LiveSpeechSource.ts";
import { FakeBrowser, FakeRecognition } from "./FakeBrowser.ts";
import type { RecognitionRequest } from "../../src/ScriptTracking/index.ts";
import type { ScreenWakeLockPlatform } from "../../src/SpeechIO/ScreenWakeLock.ts";
import type { SpeechConsent } from "../../src/Support/LiveCaptureState.ts";
import { IDBFactory } from "fake-indexeddb";
import { RehearsalSession } from "../../src/Rehearsal/index.ts";
import { FadeSettings, HintSettings, MasterySnapshot } from "../../src/Memorise/index.ts";
import { Script, ScriptDocument } from "../../src/ScriptModel/index.ts";
import { TakeMode } from "../../src/RehearsalAnalysis/index.ts";

async function eventually(assertion: () => Promise<void>): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt++) {
    try { await assertion(); return; }
    catch (error) { if (attempt === 49) throw error; }
    await new Promise<void>(resolve => setImmediate(resolve));
  }
}

const request: RecognitionRequest = { language: "en", localeIdentifier: "en-GB", contextualStrings: [] };
afterEach(() => vi.useRealTimers());

test("cloud consent is required before acquiring the microphone and read again on retry", async () => {
  const b = new FakeBrowser({ noAvailabilityAPI: true, supportsAudioTrack: false });
  let consent: SpeechConsent = "notAsked";
  const makePhrase = vi.fn(b.platform.makePhrase);
  const s = new LiveSpeechSource({ platform: { ...b.platform, makePhrase }, speechConsent: async () => consent });
  const privateRequest = { ...request, contextualStrings: ["private script phrase"] };
  await expect(s.start(privateRequest)).rejects.toMatchObject({ reason: { kind: "needsConsent" } });
  expect(s.captureStatus.needsConsent).toBe(true);
  expect(b.streams).toHaveLength(0);
  expect(b.recognitions).toHaveLength(0);
  consent = "onDeviceOnly";
  await expect(s.start(privateRequest)).rejects.toMatchObject({ reason: { kind: "onDeviceUnavailable" } });
  expect(b.streams).toHaveLength(0);
  consent = "allowed";
  await s.start(privateRequest);
  expect(s.captureStatus.needsConsent).toBe(false);
  expect(b.recognition.processLocally).toBe(false);
  expect(b.recognition.phrases).toEqual([]);
  expect(makePhrase).not.toHaveBeenCalled();
  expect(s.captureStatus).toMatchObject({ contextualPhrasesWithheld: true });
  b.recognition.results([{ transcript: "hello", isFinal: true }]);
  b.recognition.end();
  expect(b.recognitions).toHaveLength(2);
  expect(b.recognition.phrases).toEqual([]);
  expect(makePhrase).not.toHaveBeenCalled();
  expect(s.captureStatus).toMatchObject({ contextualPhrasesWithheld: true });
  await s.stop();
  expect(s.captureStatus).toMatchObject({ contextualPhrasesWithheld: true });
  await s.start(request);
  expect(s.captureStatus).not.toHaveProperty("contextualPhrasesWithheld");
  await s.stop();
});

test("cloud capture records withholding even when recognition reports an error during start", async () => {
  const b = new FakeBrowser();
  const Refused = class extends FakeRecognition {
    constructor() { super(b); }
    override start(): void { this.error("network"); }
  };
  const s = new LiveSpeechSource({ platform: { ...b.platform, recognition: Refused }, allowCloud: true });
  const stream = await s.start({ ...request, contextualStrings: ["private script phrase"] });
  const outcome = (async () => { for await (const _event of stream) { /* drain */ } })().catch(e => e);
  await s.stop();
  expect(await outcome).toBeInstanceOf(Error);
  expect(b.recognition.phrases).toEqual([]);
  expect(s.captureStatus.contextualPhrasesWithheld).toBe(true);
  expect(s.captureStatus.mode).toBe("inactive");
});

test("revoked cloud consent during microphone permission cannot start recognition", async () => {
  const b = new FakeBrowser({ noAvailabilityAPI: true });
  let consent: SpeechConsent = "allowed";
  let grant!: () => void;
  const permission = new Promise<void>(resolve => { grant = resolve; });
  const getUserMedia = vi.fn(async (constraints: { audio: Record<string, boolean> }) => {
    await permission;
    return b.platform.getUserMedia!(constraints);
  });
  const s = new LiveSpeechSource({ platform: { ...b.platform, getUserMedia }, speechConsent: async () => consent });
  const starting = s.start(request);
  const rejected = expect(starting).rejects.toMatchObject({ reason: { kind: "onDeviceUnavailable" } });
  await eventually(async () => { expect(getUserMedia).toHaveBeenCalledOnce(); });
  consent = "onDeviceOnly";
  grant();
  await rejected;
  expect(b.streams[0]?.track.stopped).toBe(true);
  expect(b.recognitions).toHaveLength(0);
});

test("silent recognition startup retries twice, reports interruption and preserves audio", async () => {
  vi.useFakeTimers();
  const b = new FakeBrowser();
  const Silent = class extends FakeRecognition {
    constructor() { super(b); }
    override start(): void { this.started = true; }
  };
  const writes: Blob[] = [];
  const makePhrase = vi.fn(b.platform.makePhrase);
  const s = new LiveSpeechSource({ platform: { ...b.platform, recognition: Silent, makePhrase }, allowCloud: true });
  const stream = await s.start({ ...request, contextualStrings: ["private script phrase"], recording: { write: async blob => { writes.push(blob); } } });
  const outcome = (async () => { for await (const _event of stream) { /* drain */ } })().catch(e => e);
  await vi.advanceTimersByTimeAsync(17_000);
  expect(b.recognitions).toHaveLength(3);
  expect(b.recognitions.every(r => r.phrases.length === 0)).toBe(true);
  expect(makePhrase).not.toHaveBeenCalled();
  expect(s.captureStatus.contextualPhrasesWithheld).toBe(true);
  expect(s.captureStatus.interruptions).toBe(3);
  expect(s.captureStatus.interruption).toMatch(/recognition/i);
  expect(await outcome).toBeInstanceOf(Error);
  expect(writes).toHaveLength(1);
  expect(b.streams[0]?.track.stopped).toBe(true);
});

test("silence is not a stall, sustained voiced input without results restarts once", async () => {
  vi.useFakeTimers();
  const b = new FakeBrowser();
  const s = new LiveSpeechSource({ platform: b.platform });
  await s.start(request);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(b.recognitions).toHaveLength(1);
  b.contexts[0]!.analyser.amplitude = 0.1;
  await vi.advanceTimersByTimeAsync(4_000);
  expect(b.recognitions).toHaveLength(2);
  expect(s.captureStatus.interruptions).toBe(1);
  b.recognition.results([{ transcript: "hello", isFinal: true }]);
  b.contexts[0]!.analyser.amplitude = 0;
  await vi.advanceTimersByTimeAsync(20_000);
  expect(b.recognitions).toHaveLength(2);
  await s.stop();
});

test("wake lock follows visibility and stops with capture", async () => {
  const b = new FakeBrowser();
  let visible = true;
  const listeners = new Set<() => void>();
  const release = vi.fn(async () => {});
  const requestLock = vi.fn(async () => ({ release, released: false, addEventListener: () => {} }));
  const wakeLock: ScreenWakeLockPlatform = {
    visible: () => visible,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    request: requestLock,
  };
  const s = new LiveSpeechSource({ platform: { ...b.platform, wakeLock } });
  await s.start(request);
  await Promise.resolve();
  expect(requestLock).toHaveBeenCalledTimes(1);
  expect(s.captureStatus.wakeLock).toBe("held");
  visible = false; listeners.forEach(listener => listener());
  expect(release).toHaveBeenCalledTimes(1);
  visible = true; listeners.forEach(listener => listener());
  await Promise.resolve();
  expect(requestLock).toHaveBeenCalledTimes(2);
  await s.stop();
  expect(release).toHaveBeenCalledTimes(2);
  expect(listeners.size).toBe(0);
});

test("duplicate visible notifications share a pending wake lock and a late grant is released", async () => {
  const b = new FakeBrowser();
  const release = vi.fn(async () => {});
  const sentinel = { release, released: false, addEventListener: () => {} };
  let grant!: (value: typeof sentinel) => void;
  const pending = new Promise<typeof sentinel>(resolve => { grant = resolve; });
  const requestLock = vi.fn(() => pending);
  const listeners = new Set<() => void>();
  const wakeLock: ScreenWakeLockPlatform = {
    visible: () => true,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    request: requestLock,
  };
  const s = new LiveSpeechSource({ platform: { ...b.platform, wakeLock } });
  await s.start(request);
  listeners.forEach(listener => listener());
  expect(requestLock).toHaveBeenCalledOnce();
  await s.stop();
  grant(sentinel);
  await pending;
  expect(release).toHaveBeenCalledOnce();
  expect(s.captureStatus.wakeLock).toBe("inactive");
});

test("muted dual capture stops the encoder immediately and advertises recognition-only", async () => {
  const b = new FakeBrowser({ supportsAudioTrack: false });
  const s = new LiveSpeechSource({ platform: b.platform });
  const write = vi.fn(async (_blob: Blob) => {});
  await s.start({ ...request, recording: { write } });
  const track = b.streams[0]!.track;
  track.muted = true;
  track.onmute?.();
  expect(b.recorders[0]?.state).toBe("inactive");
  expect(s.captureStatus.mode).toBe("recognitionOnly");
  expect(s.recordingError?.message).toMatch(/muted/i);
  expect(track.stopped).toBe(true);
  b.recognition.results([{ transcript: "hello", isFinal: true }]);
  await s.stop();
  expect(write).not.toHaveBeenCalled();
});

test("muted Safari meter-only capture releases the competing microphone", async () => {
  const b = new FakeBrowser({ supportsAudioTrack: false });
  const s = new LiveSpeechSource({ platform: b.platform });
  await s.start(request);
  const track = b.streams[0]!.track;
  track.muted = true;
  track.onmute?.();
  expect(track.stopped).toBe(true);
  expect(s.recordingError).toBeUndefined();
  expect(b.recognition.abortCalls).toBe(0);
  await s.stop();
});

test.each(["normal", "muted", "failed"] as const)("checkpoint shutdown (%s) releases the mic but waits for pending journal writes", async mode => {
  const b = new FakeBrowser({ supportsAudioTrack: false });
  const s = new LiveSpeechSource({ platform: b.platform });
  let releaseWrite!: () => void;
  const pending = new Promise<void>(resolve => { releaseWrite = resolve; });
  const checkpoint = vi.fn(() => pending);
  const writeSegments = vi.fn(async (_audio: Blob[]) => {});
  const target = { write: async (_audio: Blob) => {}, checkpoint, finalizePart: async () => {}, writeSegments };
  await s.start({ ...request, recording: target });
  b.recorders[0]!.ondataavailable?.({ data: new Blob(["first"], { type: "audio/mp4" }) });
  await eventually(async () => { expect(checkpoint).toHaveBeenCalledOnce(); });
  if (mode === "muted") {
    const track = b.streams[0]!.track;
    track.muted = true;
    track.onmute?.();
  } else if (mode === "failed") {
    b.recorders[0]!.fail("encoder failure");
    expect(b.recorders[0]?.state).toBe("inactive");
  }
  let stopped = false;
  const stopping = s.stop().then(() => { stopped = true; });
  await new Promise<void>(resolve => setImmediate(resolve));
  const releasedBeforeWrite = b.streams[0]?.track.stopped;
  const stoppedBeforeWrite = stopped;
  releaseWrite();
  await stopping;
  expect(releasedBeforeWrite).toBe(true);
  expect(stoppedBeforeWrite).toBe(false);
  expect(writeSegments).toHaveBeenCalledTimes(mode === "normal" ? 1 : 0);
});

test("audio is checkpointed before stop, finalized in independent parts and recovered on reopen", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const b = new FakeBrowser();
  const factory = new IDBFactory();
  const script = Script.make({ title: "Test", body: "Hello there.", language: "en", localeIdentifier: "en-GB" });
  const document = new ScriptDocument(script);
  const session = new RehearsalSession({
    script, document, mode: TakeMode.fullRun, mastery: MasterySnapshot.fresh(document),
    fade: FadeSettings.default, hints: HintSettings.default, speech: new LiveSpeechSource({ platform: b.platform }),
    contextualStrings: [], recordingFileName: "pending", recordingCheckpointFactory: factory,
  });
  await session.start();
  b.recorders[0]!.ondataavailable?.({ data: new Blob(["first"], { type: "audio/mp4" }) });
  await eventually(async () => {
    const [take] = await RehearsalSession.recoverInterruptedTakes(factory);
    expect(take?.scriptID).toBe(script.id);
    expect(take?.segments[0]?.finalized).toBe(false);
    expect(await take?.segments[0]?.audio.text()).toBe("first");
  });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(b.recorders).toHaveLength(2);
  expect(b.recorders[0]?.state).toBe("inactive");
  expect(b.recorders[1]?.state).toBe("recording");
  b.recorders[1]!.ondataavailable?.({ data: new Blob(["second"], { type: "audio/mp4" }) });
  await eventually(async () => {
    const [take] = await RehearsalSession.recoverInterruptedTakes(factory);
    expect(take?.segments.map(segment => segment.finalized)).toEqual([true, false]);
    expect(await take?.segments[0]?.audio.text()).toBe("firsttake audio");
    expect(await take?.segments[1]?.audio.text()).toBe("second");
  });
  const result = await session.finish();
  const recovered = await RehearsalSession.recoverInterruptedTakes(factory);
  expect(recovered[0]?.takeID).toBe(result.take.id);
  expect(recovered[0]?.segments.map(segment => segment.finalized)).toEqual([true, true]);
  expect(result.recordingSegments).toHaveLength(2);
  await RehearsalSession.acknowledgeRecoveredTake(result.take.id, factory);
  expect(await RehearsalSession.recoverInterruptedTakes(factory)).toEqual([]);
});

function journaledSession(b: FakeBrowser) {
  const script = Script.make({ title: "Test", body: "Hello there.", language: "en", localeIdentifier: "en-GB" });
  const document = new ScriptDocument(script);
  return new RehearsalSession({
    script, document, mode: TakeMode.fullRun, mastery: MasterySnapshot.fresh(document),
    fade: FadeSettings.default, hints: HintSettings.default, speech: new LiveSpeechSource({ platform: b.platform }),
    contextualStrings: [], recordingFileName: "pending", recordingCheckpointFactory: new IDBFactory(),
  });
}

test("an encoder that fails after a rotation keeps the take's audio up to that part", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const b = new FakeBrowser();
  const session = journaledSession(b);
  await session.start();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(b.recorders).toHaveLength(2);
  b.recorders[1]!.fail("Encoder initialization failed");
  await vi.advanceTimersByTimeAsync(20_000);
  expect(b.recorders).toHaveLength(2);
  const result = await session.finish();
  expect(await Promise.all(result.recordingSegments.map(audio => audio.text()))).toEqual(["take audio"]);
  expect(result.take.audioFileName).toBe("pending");
});

test("a stretch that stops recording early keeps the stretches before it and drops the ones after", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const b = new FakeBrowser();
  const session = journaledSession(b);
  await session.start();
  await session.pause();
  await session.resume();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(b.recorders).toHaveLength(3);
  b.recorders[2]!.fail("Encoder initialization failed");
  await session.pause();
  await session.resume();
  expect(b.recorders).toHaveLength(4);
  const result = await session.finish();
  expect(result.recordingSegments).toHaveLength(2);
  expect(result.take.audioFileName).toBe("pending");
});

test("a browser that refuses its own speech service says so, instead of blaming the connection", async () => {
  // A browser without the system's speech permission, or with speech recognition turned off for it.
  const b = new FakeBrowser({ noAvailabilityAPI: true });
  const s = new LiveSpeechSource({ platform: b.platform, allowCloud: true });
  const stream = await s.start(request);
  const outcome = (async () => { for await (const _event of stream) { /* drain */ } })().catch(e => e);
  b.recognition.error("service-not-allowed");
  expect(await outcome).toMatchObject({ reason: { kind: "serviceNotAllowed" } });
  await s.stop();
});
