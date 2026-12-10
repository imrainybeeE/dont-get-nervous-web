import { IDBFactory } from "fake-indexeddb";
import { expect, test } from "vitest";
import { FadeSettings, HintSettings, MasterySnapshot, TokenMastery } from "../../src/Memorise/index.ts";
import { LocalRehearsalCheckpointStore, ManualSessionClock, RehearsalSession } from "../../src/Rehearsal/index.ts";
import { TakeMode } from "../../src/RehearsalAnalysis/index.ts";
import { Script, ScriptDocument } from "../../src/ScriptModel/index.ts";
import type { LiveCaptureStatus } from "../../src/Support/LiveCaptureState.ts";
import { RecordingJournal } from "../../src/Support/RecordingJournal.ts";
import { range } from "../../src/Support/Range.ts";
import { FakeSpeech, FakeTracker, heard } from "./Fakes.ts";

class Lifecycle extends EventTarget {
  visibilityState: DocumentVisibilityState = "visible";
  hide(): void {
    this.visibilityState = "hidden";
    this.dispatchEvent(new Event("visibilitychange"));
  }
  show(): void {
    this.visibilityState = "visible";
    this.dispatchEvent(new Event("visibilitychange"));
  }
}

class ObservableSpeech extends FakeSpeech {
  captureStatus: LiveCaptureStatus = { needsConsent: false, mode: "recognitionAndRecording", interruptions: 0, wakeLock: "held" };
  #listeners = new Set<() => void>();
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
  interrupt(): void {
    this.captureStatus = { ...this.captureStatus, interruptions: 1, interruption: "Capture stopped responding." };
    for (const listener of this.#listeners) listener();
  }
}

function fixture({ mode = TakeMode.timed(20), realTracker = false, lifecycle, speech = new FakeSpeech(),
  recording = false }: { mode?: TakeMode; realTracker?: boolean; lifecycle?: Lifecycle; speech?: FakeSpeech; recording?: boolean } = {}) {
  const factory = new IDBFactory();
  const store = new LocalRehearsalCheckpointStore(factory);
  const clock = new ManualSessionClock();
  const script = Script.make({ title: "Pitch", body: "Good morning judges. Today we begin.", language: "en", strictness: "verbatim" });
  const document = new ScriptDocument(script);
  const session = new RehearsalSession({
    script, document, mode, mastery: MasterySnapshot.make({
      revision: document.revision, tokens: document.tokens.map(() => TokenMastery.make({ cleanStreak: 2 })),
    }),
    fade: FadeSettings.default, hints: HintSettings.default, speech, clock,
    contextualStrings: [], recordingFileName: recording ? "take.m4a" : undefined,
    recordingCheckpointFactory: factory, checkpointStore: store,
    ...(lifecycle ? { lifecycle } : {}),
    tracker: realTracker ? undefined : new FakeTracker(document),
  });
  return { factory, store, session, clock, speech };
}

test("a hidden tab freezes the take and rejects speech from the gap; explicit resume uses a new stretch", async () => {
  const lifecycle = new Lifecycle();
  const { session, clock, speech, store } = fixture({ lifecycle });
  await session.start();
  clock.advance(1);
  session.handle({ kind: "final", words: heard("Good", 0.2), at: 0.7 });
  lifecycle.hide();
  expect(session.phase).toBe("paused");
  expect(session.elapsed).toBe(1);
  clock.advance(60);
  // A result arriving late from the previous stream must not grade speech heard during the gap.
  session.handle({ kind: "final", words: heard("morning", 40), at: 41 });
  await session.resume();
  expect(session.phase).toBe("paused");
  expect(speech.requests).toHaveLength(1);
  lifecycle.show();
  await session.resume();
  expect(session.phase).toBe("listening");
  expect(speech.requests).toHaveLength(2);
  clock.advance(1);
  session.handle({ kind: "final", words: heard("morning", 0.2), at: 0.7 });
  session.tick(2);
  expect(session.pace?.aheadBy).toBeCloseTo(session.pace!.expectedElapsed - 2);
  const result = await session.finish();
  expect(result.take.duration).toBe(2);
  expect(result.take.heardWords.map(word => word.text)).toEqual(["Good", "morning"]);
  expect(result.take.tokenTimes.slice(0, 2)).toEqual([0.2, 1.2]);
  expect(result.take.outcomes.slice(0, 3)).toEqual(["clean", "clean", "notReached"]);
  expect((await store.load())[0]?.phase).toBe("finished");
});

test("a recognizer suspension pauses instead of counting the unobserved gap", async () => {
  const speech = new ObservableSpeech();
  const { session, clock } = fixture({ speech });
  await session.start();
  clock.advance(1);
  session.handle({ kind: "final", words: heard("Good", 0.2), at: 0.8 });
  clock.advance(10);
  speech.interrupt();
  expect(session.phase).toBe("paused");
  expect(session.elapsed).toBe(1);
  const result = await session.finish();
  expect(result.take.duration).toBe(1);
  expect(result.take.outcomes[0]).toBe("clean");
});

test("a callback delivered before the first tick after thaw cannot grade the suspended interval", async () => {
  const { session, clock } = fixture({ lifecycle: new Lifecycle() });
  await session.start();
  clock.advance(1);
  session.handle({ kind: "final", words: heard("Good", 0.2), at: 0.7 });
  clock.advance(30);
  session.handle({ kind: "final", words: heard("morning", 20), at: 21 });
  expect(session.phase).toBe("paused");
  expect(session.elapsed).toBe(1);
  const result = await session.finish();
  expect(result.take.heardWords.map(word => word.text)).toEqual(["Good"]);
  expect(result.take.duration).toBe(1);
});

test("a killed tab leaves confirmed outcomes, hints, timings and raw audio discoverable by a new store", async () => {
  const { session, clock, factory } = fixture({ recording: true, realTracker: true, mode: TakeMode.fullRun });
  await session.start();
  clock.advance(1.5);
  session.handle({ kind: "final", words: heard("Good morning judges", 0), at: 1.5 });
  session.requestHint();
  expect(session.activeHint).toBeDefined();
  session.handle({ kind: "volatile", words: heard("Today we begin", 1.5), at: 3 });
  // Simulate the independent audio journal's last durable chunk, then abandon the live session.
  await new RecordingJournal(factory).checkpoint({
    takeID: session.takeID, scriptID: session.script.id, startedAt: new Date(), stretch: 0,
  }, 0, 0, new Blob(["raw audio prefix"], { type: "audio/mp4" }));
  await session.flushCheckpoint();
  const recovered = await RehearsalSession.recoverInterrupted(new LocalRehearsalCheckpointStore(factory), factory);
  expect(recovered).toHaveLength(1);
  const { checkpoint, recording } = recovered[0]!;
  expect(checkpoint.phase).toBe("interrupted");
  expect(checkpoint.takeID).toBe(session.takeID);
  expect(checkpoint.cursor).toBe(3);
  expect(checkpoint.result.take.outcomes).toEqual(["clean", "clean", "clean", "notReached", "notReached", "notReached"]);
  expect(checkpoint.result.take.tokenTimes.slice(0, 3)).toEqual([0, 0.5, 1]);
  expect(checkpoint.result.take.heardWords.map(word => word.text)).toEqual(["Good", "morning", "judges"]);
  expect(checkpoint.result.mastery.tokens.slice(0, 3).map(token => token.cleanStreak)).toEqual([3, 3, 3]);
  expect(checkpoint.result.report.reached).toBe(0.5);
  expect(checkpoint.result.take.hints).toHaveLength(1);
  expect(checkpoint.result.report.hintsUsed).toBe(1);
  expect(checkpoint.result.take.audioFileName).toBeUndefined();
  expect(recording?.segments[0]?.finalized).toBe(false);
  expect(await recording?.segments[0]?.audio.text()).toBe("raw audio prefix");
  // The manual clock never schedules timers; no finish or save was required for recovery.
});

test("a drill checkpoint uses the same failed-restart and dirty-pass rules as normal finish", async () => {
  const { session, clock, factory, store } = fixture({ mode: TakeMode.drill(range(0, 3), 2), realTracker: true });
  await session.start();
  clock.advance(1);
  session.handle({ kind: "final", words: heard("Good morning", 0), at: 1 });
  session.jump(0);
  expect(session.drill?.passes.map(pass => pass.clean)).toEqual([false]);
  clock.advance(1);
  session.handle({ kind: "final", words: heard("Good morning", 1), at: 2 });
  session.jump(1);
  clock.advance(1);
  session.handle({ kind: "final", words: heard("morning judges", 2), at: 3 });
  await session.flushCheckpoint();
  const [recovered] = await RehearsalSession.recoverInterrupted(store, factory);
  const livePasses = session.drill?.passes;
  const finished = await session.finish();
  expect(finished.take.drillPasses.map(pass => pass.clean)).toEqual([false, false]);
  expect(recovered?.checkpoint.result.take.drillPasses).toEqual(finished.take.drillPasses);
  expect(livePasses?.map(pass => pass.clean)).toEqual([false, false]);
  expect(recovered?.checkpoint.result.mastery).toEqual(finished.mastery);
});

test("finished results are returned unchanged until saved, then recovery is a no-op", async () => {
  const { session, clock, factory, store } = fixture();
  await session.start();
  clock.advance(1);
  session.handle({ kind: "final", words: heard("Good", 0), at: 0.5 });
  const { recordingSegments: _, ...finished } = await session.finish();
  const [recovered] = await RehearsalSession.recoverInterrupted(store, factory);
  expect(recovered?.checkpoint.phase).toBe("finished");
  expect(recovered?.checkpoint.result).toEqual(finished);
  expect(await RehearsalSession.recoverInterrupted(store, factory, new Set([finished.take.id]))).toEqual([]);
  await RehearsalSession.acknowledgeCheckpoint(finished.take.id, store);
  expect(await RehearsalSession.recoverInterrupted(store, factory)).toEqual([]);
});
