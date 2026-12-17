import { IDBFactory } from "fake-indexeddb";
import { afterEach, expect, test, vi } from "vitest";
import { Backend } from "../src/backend/Backend.ts";
import { DemoSpeechSource } from "../src/backend/DemoSpeechSource.ts";
import { RehearsalController, RehearsalRecoveryController } from "../src/data/rehearsal.ts";
import { FadeSettings } from "../../src/Memorise/index.ts";
import { LocalRehearsalCheckpointStore, ManualSessionClock, type RehearsalCheckpoint } from "../../src/Rehearsal/index.ts";
import { TakeMode } from "../../src/RehearsalAnalysis/index.ts";
import { LiveSpeechSource, SpeechIOError, type SpeechIOErrorReason } from "../../src/SpeechIO/index.ts";
import { HeardWord, type TranscriptEvent } from "../../src/ScriptTracking/index.ts";
import { FakeBrowser } from "../../test/SpeechIO/FakeBrowser.ts";

const opened: Backend[] = [];
async function open(indexedDB = new IDBFactory(), clock = new ManualSessionClock()) {
  const backend = await Backend.open({ indexedDB, clock, fetch: async () => { throw new Error("Unexpected network"); } });
  opened.push(backend);
  return backend;
}
async function setup() {
  const indexedDB = new IDBFactory(), clock = new ManualSessionClock();
  const backend = await open(indexedDB, clock);
  await backend.settings.update(settings => { settings.recordings.keepAudio = false; });
  const { script } = await backend.scripts.create({ title: "Practice", body: "Good morning judges. Welcome friends.", language: "en", strictness: "verbatim" });
  return { backend, script, clock, indexedDB };
}
const events: TranscriptEvent[] = [
  { kind: "final", at: 0, words: [HeardWord.make("Good", 0, 0, 0.99)] },
  { kind: "final", at: 1, words: [HeardWord.make("morning", 0.5, 1, 0.99)] },
  { kind: "ended", at: 9 },
];
afterEach(() => {
  for (const backend of opened.splice(0)) backend.close();
  vi.restoreAllMocks();
});

test("demo take starts, pauses, resumes, reports pace and saves exactly once", async () => {
  const { backend, script, clock } = await setup();
  const factory = vi.spyOn(backend, "createRehearsalSession");
  const save = vi.spyOn(backend, "saveRehearsal");
  const controller = new RehearsalController(backend, script.id, TakeMode.timed(10), { demo: true, demoEvents: events });
  expect(controller.getSnapshot().phase).toBe("ready");
  expect(controller.getSnapshot().demo).toBe(true);
  expect(factory).not.toHaveBeenCalled();
  await controller.start();
  expect(controller.getSnapshot().phase).toBe("listening");
  expect(controller.getSnapshot().tokens[0]?.status.kind).toBe("correct");
  const session = await factory.mock.results[0]!.value;
  clock.advance(1);
  session.tick(1);
  expect(controller.getSnapshot().elapsed).toBe(1);
  expect(controller.getSnapshot().pace?.target).toBe(10);
  await controller.pause();
  expect(controller.getSnapshot().phase).toBe("paused");
  clock.advance(20);
  expect(controller.getSnapshot().elapsed).toBe(1);
  await controller.resume();
  expect(controller.getSnapshot().phase).toBe("listening");
  expect(controller.getSnapshot().tokens[1]?.status.kind).toBe("correct");
  clock.advance(1);
  const [first, second] = await Promise.all([controller.finish(), controller.finish()]);
  expect(first).toBeDefined();
  expect(second).toBe(first);
  expect(first?.duration).toBeCloseTo(2);
  expect(controller.getSnapshot().phase).toBe("finished");
  expect(controller.getSnapshot().savedTake).toBe(first);
  expect(await controller.finish()).toBe(first);
  expect(factory).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledTimes(1);
  // Demo takes save to the separate demo library, never the student's real one.
  expect(await backend.takeLibrary(true).takes.takes(script.id)).toEqual([first]);
  expect(await backend.takes.takes(script.id)).toEqual([]);
});

test("word snapshots keep identity and notify only the affected words", async () => {
  const { backend, script, clock } = await setup();
  await backend.scripts.setFadeSettings(FadeSettings.make({ cleanRoundsToInitial: 0, cleanRoundsToHidden: 0 }), script.id);
  const factory = vi.spyOn(backend, "createRehearsalSession");
  const controller = new RehearsalController(backend, script, TakeMode.fullRun, { demo: true, demoEvents: events });
  await controller.start();
  const initial = controller.getSnapshot();
  const session = await factory.mock.results[0]!.value;
  const first = vi.fn(), next = vi.fn(), later = vi.fn(), general = vi.fn();
  const stops = [controller.subscribeToken(0, first), controller.subscribeToken(1, next),
    controller.subscribeToken(4, later), controller.subscribe(general)];
  session.handle({ kind: "audioLevel", level: 0.4, at: 0.2 });
  clock.advance(0.2);
  session.tick(0.2);
  expect(controller.getSnapshot().audioLevel).toBe(0.4);
  expect(controller.getSnapshot().elapsed).toBe(0.2);
  expect(controller.getSnapshot().tokens).toBe(initial.tokens);
  expect(general).toHaveBeenCalled();
  expect(first).not.toHaveBeenCalled();
  expect(next).not.toHaveBeenCalled();
  expect(later).not.toHaveBeenCalled();
  controller.requestHint();
  expect(controller.getSnapshot().activeHint).toBeDefined();
  expect(controller.getToken(1)?.hint).toBeDefined();
  expect(controller.getToken(0)).toBe(initial.tokens[0]);
  expect(controller.getToken(4)).toBe(initial.tokens[4]);
  expect(first).not.toHaveBeenCalled();
  expect(next).toHaveBeenCalledTimes(1);
  expect(later).not.toHaveBeenCalled();
  const hinted = controller.getToken(1);
  controller.jump(3);
  expect(controller.getSnapshot().liveCursor).toBe(3);
  expect(controller.getToken(1)).toBe(hinted);
  const beforeRecognition = controller.getToken(3);
  const recognised = vi.fn();
  const stopRecognised = controller.subscribeToken(3, recognised);
  session.handle({ kind: "final", at: 0.3, words: [HeardWord.make("Welcome", 0.2, 0.3, 0.99)] });
  expect(controller.getToken(3)?.status.kind).toBe("correct");
  expect(controller.getToken(3)).not.toBe(beforeRecognition);
  expect(recognised).toHaveBeenCalledTimes(1);
  expect(controller.getToken(4)).toBe(initial.tokens[4]);
  expect(later).not.toHaveBeenCalled();
  stopRecognised();
  for (const stop of stops) stop();
  await controller.finish();
});

test("drill progress and explicit discard are exposed without writing a take", async () => {
  const { backend, script } = await setup();
  const controller = new RehearsalController(backend, script.id, TakeMode.drill({ lowerBound: 0, upperBound: 2 }, 2), { demo: true, demoEvents: events });
  await controller.start();
  expect(controller.getSnapshot().drill?.needed).toBe(2);
  expect(controller.getSnapshot().drill?.range).toEqual({ lowerBound: 0, upperBound: 2 });
  await controller.discard();
  expect(controller.getSnapshot().discarded).toBe(true);
  expect(controller.getSnapshot().phase).toBe("finished");
  await controller.start();
  expect(await controller.finish()).toBeUndefined();
  expect(await backend.takes.takes(script.id)).toEqual([]);
});

test.each(["allowed", "onDeviceOnly"] as const)("cloud consent is gated and %s is respected", async choice => {
  const { backend, script, indexedDB } = await setup();
  const browser = new FakeBrowser({ noAvailabilityAPI: true, supportsAudioTrack: false });
  const factory = vi.spyOn(backend, "createRehearsalSession");
  const controller = new RehearsalController(backend, script.id, TakeMode.fullRun, { platform: browser.platform });
  await controller.start();
  expect(controller.getSnapshot()).toMatchObject({ phase: "ready", needsSpeechConsent: true, speechConsent: "notAsked" });
  expect(browser.streams).toHaveLength(0);
  expect(browser.recognitions).toHaveLength(0);
  await controller.setSpeechConsent(choice);
  expect(controller.getSnapshot()).toMatchObject({ needsSpeechConsent: false, speechConsent: choice });
  expect(await backend.speechConsent()).toBe(choice);
  expect(await (await open(indexedDB)).speechConsent()).toBe(choice);
  expect(factory).toHaveBeenCalledTimes(1);
  if (choice === "allowed") {
    expect(controller.getSnapshot().phase).toBe("listening");
    expect(controller.getSnapshot().errorMessage).toBeUndefined();
    expect(browser.recognitions).toHaveLength(1);
    expect(browser.recognition.processLocally).toBe(false);
    await controller.finish();
  } else {
    expect(controller.getSnapshot().phase).toBe("ready");
    expect(controller.getSnapshot().errorMessage).toMatch(/cannot recognise/);
    expect(browser.streams).toHaveLength(0);
    expect(browser.recognitions).toHaveLength(0);
    expect(await controller.finish()).toBeUndefined();
    await controller.discard();
    expect(await new LocalRehearsalCheckpointStore(indexedDB).load()).toEqual([]);
    expect(await backend.takes.takes(script.id)).toEqual([]);
  }
});

const speechFailures: { [K in SpeechIOErrorReason["kind"]]: Extract<SpeechIOErrorReason, { kind: K }> } = {
  microphonePermissionDenied: { kind: "microphonePermissionDenied" },
  modelNotInstalled: { kind: "modelNotInstalled", locale: "en-SG" },
  unsupportedLocale: { kind: "unsupportedLocale", locale: "ms-MY" },
  audioEngine: { kind: "audioEngine", message: "Microphone disconnected." },
  recognizer: { kind: "recognizer", message: "Recognition failed." },
  noRecognizer: { kind: "noRecognizer" },
  onDeviceUnavailable: { kind: "onDeviceUnavailable", locale: "zh-CN" },
  needsConsent: { kind: "needsConsent", locale: "en-SG" },
  serviceNotAllowed: { kind: "serviceNotAllowed" },
  unsupported: { kind: "unsupported", message: "Unsupported capture." },
  undecodableRecording: { kind: "undecodableRecording", message: "Cannot decode recording." },
};
test.each(Object.values(speechFailures))("speech error $kind becomes observable state", async reason => {
  const { backend, script } = await setup();
  const failure = new SpeechIOError(reason);
  const source = vi.spyOn(LiveSpeechSource.prototype, "start").mockRejectedValueOnce(failure);
  const controller = new RehearsalController(backend, script.id, TakeMode.fullRun, { platform: new FakeBrowser().platform });
  const changed = vi.fn();
  const stop = controller.subscribe(changed);
  await expect(controller.start()).resolves.toBeUndefined();
  expect(source).toHaveBeenCalledTimes(1);
  expect(controller.getSnapshot()).toMatchObject({ phase: "ready", errorMessage: failure.message });
  expect(controller.getSnapshot().busy).toBeUndefined();
  expect(changed).toHaveBeenCalled();
  stop();
  await controller.discard();
});

test("capture failure after start pauses with an error, then the same take resumes", async () => {
  const { backend, script } = await setup();
  await backend.setSpeechConsent("allowed");
  const browser = new FakeBrowser({ noAvailabilityAPI: true });
  const controller = new RehearsalController(backend, script.id, TakeMode.fullRun, { platform: browser.platform });
  await controller.start();
  expect(controller.getSnapshot().phase).toBe("listening");
  browser.recognition.error("network");
  await vi.waitFor(() => expect(controller.getSnapshot().phase).toBe("paused"));
  expect(controller.getSnapshot().errorMessage).toBeTruthy();
  await controller.resume();
  expect(controller.getSnapshot().phase).toBe("listening");
  expect(controller.getSnapshot().errorMessage).toBeUndefined();
  await controller.finish();
  expect(await backend.takes.takes(script.id)).toHaveLength(1);
});

test("failed save is surfaced and retries the original finished result once", async () => {
  const { backend, script } = await setup();
  const save = vi.spyOn(backend, "saveRehearsal").mockRejectedValueOnce(new Error("Disk full"));
  const controller = new RehearsalController(backend, script.id, TakeMode.fullRun, { demo: true, demoEvents: events });
  await controller.start();
  expect(await controller.finish()).toBeUndefined();
  expect(controller.getSnapshot()).toMatchObject({ phase: "finished", errorMessage: "Disk full" });
  expect(await backend.takes.takes(script.id)).toEqual([]);
  const failedResult = save.mock.calls[0]![0];
  const [saved, repeated] = await Promise.all([controller.finish(), controller.finish()]);
  expect(saved?.id).toBe(failedResult.take.id);
  expect(repeated).toBe(saved);
  expect(save).toHaveBeenCalledTimes(2);
  expect(save.mock.calls[1]![0]).toBe(failedResult);
  expect(controller.getSnapshot().errorMessage).toBeUndefined();
  expect(await backend.takeLibrary(true).takes.takes(script.id)).toEqual([saved]);
  expect(await backend.takes.takes(script.id)).toEqual([]);
});

test("StrictMode subscription and start replay creates one session and one capture", async () => {
  const { backend, script } = await setup();
  const factory = vi.spyOn(backend, "createRehearsalSession");
  const start = vi.spyOn(DemoSpeechSource.prototype, "start");
  const make = () => new RehearsalController(backend, script.id, TakeMode.fullRun, { demo: true, demoEvents: events });
  // StrictMode first invokes the pure state initializer twice, discarding one value.
  make();
  const controller = make();
  expect(factory).not.toHaveBeenCalled();
  const firstMount = controller.subscribe(vi.fn());
  const starting = controller.start();
  firstMount();
  const secondMount = controller.subscribe(vi.fn());
  const replay = controller.start();
  await Promise.all([starting, replay]);
  expect(controller.getSnapshot().phase).toBe("listening");
  expect(factory).toHaveBeenCalledTimes(1);
  expect(start).toHaveBeenCalledTimes(1);
  secondMount();
  const remount = controller.subscribe(vi.fn());
  await controller.start();
  expect(factory).toHaveBeenCalledTimes(1);
  expect(start).toHaveBeenCalledTimes(1);
  remount();
  await controller.finish();
});

async function seedRecovery() {
  const { backend, script, indexedDB } = await setup();
  const session = await backend.createRehearsalSession(script.id, TakeMode.fullRun, { demo: true, demoEvents: events });
  await session.start();
  const { recordingSegments: _, ...result } = await session.finish();
  const checkpoint: RehearsalCheckpoint = {
    version: 1, takeID: result.take.id, phase: "interrupted", cursor: 1, result,
    recordingFileName: undefined, recordingStretches: 0, finishedRecordingParts: undefined,
  };
  const store = new LocalRehearsalCheckpointStore(indexedDB);
  await store.save(checkpoint);
  return { indexedDB, script, store, checkpoint };
}

test.each(["save", "discard"] as const)("boot offers an interrupted take once, %s acknowledges it", async decision => {
  const { indexedDB, script, store, checkpoint } = await seedRecovery();
  const backend = await open(indexedDB);
  const controller = new RehearsalRecoveryController(backend);
  const decide = vi.spyOn(backend, decision === "save" ? "saveRecoveredRehearsal" : "discardRecoveredRehearsal");
  const initial = controller.getSnapshot();
  expect(initial.takes).toEqual([{
    takeID: checkpoint.takeID, scriptID: script.id, startedAt: checkpoint.result.take.startedAt,
    duration: checkpoint.result.take.duration, phase: "interrupted",
  }]);
  const firstMount = controller.subscribe(vi.fn());
  firstMount();
  const secondMount = controller.subscribe(vi.fn());
  expect(controller.getSnapshot()).toBe(initial);
  await backend.refreshRehearsalRecovery();
  expect(controller.getSnapshot()).toBe(initial);
  await Promise.all([controller[decision](checkpoint.takeID), controller[decision](checkpoint.takeID)]);
  expect(controller.getSnapshot().takes).toEqual([]);
  expect(controller.getSnapshot().busyTakeID).toBeUndefined();
  await controller[decision](checkpoint.takeID);
  expect(decide).toHaveBeenCalledTimes(1);
  expect(await store.load()).toEqual([]);
  expect((await backend.takes.takes(script.id)).map(take => take.id)).toEqual(decision === "save" ? [checkpoint.takeID] : []);
  const reopened = await open(indexedDB);
  expect(new RehearsalRecoveryController(reopened).getSnapshot().takes).toEqual([]);
  secondMount();
});

test("recovery save failure leaves the offer for an explicit retry", async () => {
  const { indexedDB, checkpoint, store } = await seedRecovery();
  const backend = await open(indexedDB);
  const controller = new RehearsalRecoveryController(backend);
  const save = vi.spyOn(backend, "saveRecoveredRehearsal").mockRejectedValueOnce(new Error("Disk full"));
  await controller.save(checkpoint.takeID);
  expect(controller.getSnapshot().takes).toHaveLength(1);
  expect(controller.getSnapshot().errorMessage).toBe("Disk full");
  expect(await store.load()).toHaveLength(1);
  await controller.save(checkpoint.takeID);
  expect(save).toHaveBeenCalledTimes(2);
  expect(controller.getSnapshot().takes).toEqual([]);
  expect(controller.getSnapshot().errorMessage).toBeUndefined();
  expect(await store.load()).toEqual([]);
});
