import { IDBFactory } from "fake-indexeddb";
import { afterEach, expect, test, vi } from "vitest";
import { Backend } from "../src/backend/Backend.ts";
import { LiveWorkspaceSession } from "../src/data/liveSession.ts";
import { RehearsalController } from "../src/data/rehearsal.ts";
import { ManualSessionClock } from "../../src/Rehearsal/index.ts";
import { TakeMode } from "../../src/RehearsalAnalysis/index.ts";
import { ScriptDocument } from "../../src/ScriptModel/index.ts";
import { HeardWord, TokenStatus, type TranscriptEvent } from "../../src/ScriptTracking/index.ts";

const opened: Backend[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const backend of opened.splice(0)) backend.close();
});

async function setup(body = "Good morning judges. Welcome friends.") {
  const backend = await Backend.open({ indexedDB: new IDBFactory(), clock: new ManualSessionClock(), fetch: async () => { throw new Error("Unexpected network"); } });
  opened.push(backend);
  await backend.settings.update(settings => { settings.recordings.keepAudio = false; });
  const { script } = await backend.scripts.create({ title: "Practice", body, language: "en", strictness: "verbatim" });
  return { backend, script, document: new ScriptDocument(script) };
}

const heard = (...words: string[]): TranscriptEvent[] =>
  [{ kind: "final", at: 0, words: words.map(word => HeardWord.make(word, 0, 0, 0.99)) }];
/** A wall clock the test moves: a take stopped within its first seconds is a false start. */
function wallClock() {
  let ms = 0;
  return { now: () => ms, pass: (seconds: number) => { ms += seconds * 1000; } };
}

function callbacks() {
  const record = { levels: 0, misses: [] as string[], done: [] as [number, number, boolean][], errors: [] as string[], dropped: [] as unknown[] };
  return {
    record,
    handlers: {
      onLevel: () => { record.levels++; },
      onMiss: (text: string) => { record.misses.push(text); },
      onDone: (said: number, wrong: number, take: unknown, _report?: unknown, dropped?: unknown) => {
        record.done.push([said, wrong, take !== undefined]);
        if (dropped) record.dropped.push(dropped);
      },
      onError: (message: string) => { record.errors.push(message); },
    },
  };
}

test("a take that reaches the last word finishes and saves by itself, once", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { backend, script, document } = await setup();
  const controller = new RehearsalController(backend, script.id, TakeMode.fullRun,
    { demo: true, demoEvents: heard("Good", "morning", "judges", "Welcome", "friends") });
  const session = new LiveWorkspaceSession(controller, document);
  expect(session.tokens.every(t => t.status.kind === "pending")).toBe(true);
  const { record, handlers } = callbacks();
  await session.start(handlers);
  expect(session.phase).toBe("listening");
  expect(record.done).toEqual([]);
  await vi.advanceTimersByTimeAsync(LiveWorkspaceSession.settle + 50);
  await vi.waitFor(() => expect(record.done).toEqual([[5, 0, true]]));
  expect(record.misses).toEqual([]);
  expect(await backend.takeLibrary(true).takes.takes(script.id)).toHaveLength(1);
  await session.stop();
  expect(record.done).toHaveLength(1);
});

test("a take finishes by itself while the meter keeps updating, and after a pause near the end", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { document } = await setup();
  // The state a browser shows at the end of a take: listening, every word decided, the meter publishing.
  const listeners = new Set<() => void>();
  const state = { phase: "listening", tokens: document.tokens.map(t => ({ index: t.index, status: TokenStatus.correct, visibility: "shown" })),
    liveCursor: document.tokens.length, audioLevel: 0.3, needsSpeechConsent: false, errorMessage: undefined, pace: undefined, drill: undefined };
  const finish = vi.fn(async () => ({ id: "take" }));
  const controller = { getSnapshot: () => state, subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); },
    start: async () => {}, finish, discard: async () => {}, pause: async () => {}, resume: async () => {}, mode: TakeMode.fullRun };
  const session = new LiveWorkspaceSession(controller as unknown as RehearsalController, document);
  const { record, handlers } = callbacks();
  await session.start(handlers);
  const meter = async (ms: number) => { for (let t = 0; t < ms; t += 100) { for (const listener of listeners) listener(); await vi.advanceTimersByTimeAsync(100); } };
  await meter(200);
  await session.pause();
  await session.resume();
  await meter(LiveWorkspaceSession.settle + 400);
  expect(finish).toHaveBeenCalledTimes(1);
  expect(record.done).toEqual([[document.tokens.length, 0, true]]);
});

test("a take that jumped ahead finishes after the last word, though the words it passed over stay open", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { document } = await setup();
  const state = { phase: "listening", tokens: document.tokens.map(t => ({ index: t.index, status: t.index < 2 ? TokenStatus.pending : TokenStatus.correct, visibility: "shown" })),
    liveCursor: document.tokens.length, audioLevel: 0.3, needsSpeechConsent: false, errorMessage: undefined, pace: undefined, drill: undefined };
  const listeners = new Set<() => void>();
  const finish = vi.fn(async () => ({ id: "take" }));
  const controller = { getSnapshot: () => state, subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); },
    start: async () => {}, finish, discard: async () => {}, pause: async () => {}, resume: async () => {}, mode: TakeMode.fullRun };
  const session = new LiveWorkspaceSession(controller as unknown as RehearsalController, document);
  const { handlers } = callbacks();
  await session.start(handlers);
  for (const listener of listeners) listener();
  await vi.advanceTimersByTimeAsync(LiveWorkspaceSession.settle + 100);
  expect(finish).toHaveBeenCalledTimes(1);
});

test("a wrong word is reported by its expected text, and stopping early still saves the take", async () => {
  const { backend, script, document } = await setup();
  const controller = new RehearsalController(backend, script.id, TakeMode.fullRun,
    { demo: true, demoEvents: heard("Good", "evening", "judges") });
  const clock = wallClock();
  const session = new LiveWorkspaceSession(controller, document, undefined, clock.now);
  const { record, handlers } = callbacks();
  await session.start(handlers);
  await vi.waitFor(() => expect(record.misses).toEqual(["morning"]));
  clock.pass(LiveWorkspaceSession.shortest);
  expect(session.liveCursor).toBeGreaterThanOrEqual(0);
  const take = await session.stop();
  expect(take).toBeDefined();
  expect(record.done).toEqual([[2, 1, true]]);
  expect(session.liveCursor).toBe(-1);
});

test("discarding a take leaves nothing saved", async () => {
  const { backend, script, document } = await setup();
  const controller = new RehearsalController(backend, script.id, TakeMode.fullRun, { demo: true, demoEvents: heard("Good") });
  const session = new LiveWorkspaceSession(controller, document);
  const { record, handlers } = callbacks();
  await session.start(handlers);
  await session.discard();
  expect(await backend.takeLibrary(true).takes.takes(script.id)).toEqual([]);
  expect(record.done).toEqual([]);
});

test("the cloud-speech question is asked once and is not reported as an error", async () => {
  const { document } = await setup();
  const listeners = new Set<() => void>();
  let state = { phase: "ready", tokens: [], liveCursor: 0, audioLevel: 0, needsSpeechConsent: true,
    errorMessage: "On-device speech recognition is unavailable. Choose whether to allow it." } as Record<string, unknown>;
  const consent: string[] = [];
  const fake = {
    getSnapshot: () => state,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); },
    start: async () => { for (const l of listeners) l(); },
    setSpeechConsent: async (choice: string) => { consent.push(choice); state = { ...state, needsSpeechConsent: false, errorMessage: undefined }; },
  };
  const session = new LiveWorkspaceSession(fake as unknown as RehearsalController, document);
  const asked: string[] = [];
  const { record, handlers } = callbacks();
  await session.start({ ...handlers, onConsentNeeded: message => { asked.push(message); } });
  for (const l of listeners) l();
  expect(asked).toEqual(["On-device speech recognition is unavailable. Choose whether to allow it."]);
  expect(record.errors).toEqual([]);
  await session.setSpeechConsent("allowed");
  expect(consent).toEqual(["allowed"]);
});

test("the saved take's report reaches onDone, so the buddy reacts to what happened", async () => {
  const { backend, script, document } = await setup();
  const controller = new RehearsalController(backend, script.id, TakeMode.fullRun, { demo: true, demoEvents: heard("Good", "evening", "judges") });
  const library = backend.takeLibrary(true);
  const clock = wallClock();
  const session = new LiveWorkspaceSession(controller, document, take => library.takes.report(take.id), clock.now);
  const reports: unknown[] = [];
  const { handlers } = callbacks();
  await session.start({ ...handlers, onDone: (_said, _wrong, _take, report) => { reports.push(report); } });
  clock.pass(LiveWorkspaceSession.shortest);
  await session.stop();
  expect(reports).toHaveLength(1);
  const report = reports[0] as { accuracy: number; reached: number; restarts: number; skips: number };
  expect(report.accuracy).toBeLessThan(1);
  expect(typeof report.reached).toBe("number");
  expect(report.restarts).toBe(0);
});

test("stopping before any word is heard keeps no take and opens no report", async () => {
  const { backend, script, document } = await setup();
  const controller = new RehearsalController(backend, script.id, TakeMode.fullRun, { demo: true, demoEvents: [] });
  const session = new LiveWorkspaceSession(controller, document);
  const { record, handlers } = callbacks();
  await session.start(handlers);
  expect(await session.stop()).toBeUndefined();
  expect(record.done).toEqual([[0, 0, false]]);
  expect(await backend.takeLibrary(true).takes.takes(script.id)).toEqual([]);
});

test("a speech error reaches the workspace in the app's words, with the fix", async () => {
  const { document } = await setup();
  const listeners = new Set<() => void>();
  let state = { phase: "ready", tokens: [], liveCursor: 0, audioLevel: 0, needsSpeechConsent: false, errorMessage: undefined } as Record<string, unknown>;
  const fake = {
    getSnapshot: () => state,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); },
    start: async () => { state = { ...state, errorMessage: "network error: wss://speech.example/private-session" }; for (const l of listeners) l(); },
  };
  const session = new LiveWorkspaceSession(fake as unknown as RehearsalController, document);
  const { record, handlers } = callbacks();
  await session.start(handlers);
  expect(record.errors).toEqual(["Speech recognition didn't work as expected. Try again, and check your internet connection. If it keeps failing, rehearse in Safari or Chrome."]);
  state = { ...state, errorMessage: "Microphone access was denied." };
  for (const l of listeners) l();
  expect(record.errors[1]).toBe("Microphone access was denied. Allow the microphone for this site in your browser's settings. On an iPad: Settings › Apps › Safari › Microphone.");
});

test("a take stopped in its first seconds, short of the end, is a false start and isn't kept", async () => {
  const { backend, script, document } = await setup();
  const controller = new RehearsalController(backend, script.id, TakeMode.fullRun,
    { demo: true, demoEvents: heard("Good", "morning") });
  const clock = wallClock();
  const session = new LiveWorkspaceSession(controller, document, undefined, clock.now);
  const { record, handlers } = callbacks();
  await session.start(handlers);
  await vi.waitFor(() => expect(session.tokens.filter(t => t.status.kind !== "pending")).toHaveLength(2));
  clock.pass(LiveWorkspaceSession.shortest - 1);
  expect(await session.stop()).toBeUndefined();
  expect(record.done).toEqual([[0, 0, false]]);
  expect(record.dropped).toEqual(["tooShort"]);
  expect(await backend.takeLibrary(true).takes.takes(script.id)).toEqual([]);
});
