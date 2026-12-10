// The whole backend in a real browser engine with real IndexedDB: write a script, rehearse it with the real tracker,
// keep the take and its recording, sync to a shared remote, and open everything on a second device.
import { afterEach, describe, expect, test } from "vitest";
import { FadeSettings, HintSettings, MasterySnapshot, TokenMastery } from "../../src/Memorise/index.ts";
import { ManualSessionClock, RehearsalSession } from "../../src/Rehearsal/index.ts";
import { TakeDetail, TakeMode, TakeReport } from "../../src/RehearsalAnalysis/index.ts";
import { Script, ScriptDocument } from "../../src/ScriptModel/index.ts";
import type { TranscriptEvent } from "../../src/ScriptTracking/index.ts";
import {
  AppSettings,
  AudioStore,
  CoachStore,
  InMemoryRemoteStore,
  ScriptRepository,
  SettingsRepository,
  SyncEngine,
  TakeRepository,
  type CoachDatabase,
  type StoredScript,
} from "../../src/Storage/index.ts";
import { FakeSpeech } from "../Rehearsal/Fakes.ts";

class Device {
  readonly audio: AudioStore;
  readonly scripts: ScriptRepository;
  readonly takes: TakeRepository;
  readonly settings: SettingsRepository;
  readonly sync: SyncEngine;

  constructor(database: CoachDatabase, remote: InMemoryRemoteStore) {
    this.audio = new AudioStore(database);
    this.scripts = new ScriptRepository(database);
    this.takes = new TakeRepository(database, this.audio);
    this.settings = new SettingsRepository(database);
    this.sync = new SyncEngine({ container: database, remote, audioStore: this.audio, accountID: "student@example.com" });
  }
}

const opened: { name: string; database: CoachDatabase }[] = [];

/** `uploadRecordings` opts the device in to syncing recordings; the app's default keeps them on the device. */
async function device(remote: InMemoryRemoteStore, options: { uploadRecordings?: boolean } = {}): Promise<Device> {
  const name = `end-to-end-${crypto.randomUUID()}`;
  const database = await CoachStore.open(indexedDB, name);
  opened.push({ name, database });
  if (options.uploadRecordings) await AppSettings.setUploadRecordings(database, true);
  return new Device(database, remote);
}

afterEach(async () => {
  for (const { name, database } of opened.splice(0)) {
    database.close();
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  }
});

function final(text: string, start: number): TranscriptEvent {
  const words = text.split(" ").map((word, offset) => ({ text: word, confidence: 0.95, start: start + offset * 0.4, end: start + offset * 0.4 + 0.3 }));
  return { kind: "final", words, at: start + words.length * 0.4 };
}

const scriptFields = (script: StoredScript | undefined) =>
  script && { id: script.script.id, title: script.script.title, body: script.script.body, language: script.script.language, revision: Script.revision(script.script) };

describe("the backend end to end", () => {
  test("a rehearsed take, its recording and the mastery it earned reach a second device, and edits come back", async () => {
    const remote = new InMemoryRemoteStore();
    const laptop = await device(remote, { uploadRecordings: true });
    const tablet = await device(remote);

    const stored = await laptop.scripts.create({
      title: "Pitch",
      body: "Good morning judges. Today I want to tell you about a problem every student has.",
      language: "en",
    });
    const document = new ScriptDocument(stored.script);
    expect(await laptop.scripts.mastery(stored.script.id)).toBeUndefined();
    // The session must start from the same durable history that the atomic
    // take save will extend, just as the app's backend does.
    const baseline = MasterySnapshot.make({
      revision: document.revision,
      rounds: 2,
      tokens: document.tokens.map(() => TokenMastery.make({ cleanStreak: 2, cleanTotal: 2, lastOutcome: "clean" })),
    });
    await laptop.scripts.saveMastery(baseline, stored.script.id);
    const initial = await laptop.scripts.mastery(stored.script.id);
    expect(initial).toEqual(baseline);
    if (!initial) throw new Error("Expected stored mastery before rehearsing");

    const session = new RehearsalSession({
      script: stored.script,
      document,
      mode: TakeMode.fullRun,
      mastery: initial,
      fade: FadeSettings.default,
      hints: HintSettings.default,
      speech: new FakeSpeech(),
      recordingFileName: undefined,
      contextualStrings: [],
      clock: new ManualSessionClock(),
    });
    await session.start();
    session.handle(final("Good morning judges Today I", 0));
    session.handle(final("Today I want to tell you about a", 3));
    session.handle(final("every student has", 8));
    const result = await session.finish();
    const problem = document.tokens.findIndex((token) => token.text === "problem");
    expect(result.take.outcomes[problem]).toBe("missed");
    expect(result.report.restarts).toBe(1);

    const recording = new Blob([new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 77, 52, 65, 32])], { type: "audio/mp4" });
    const take = await laptop.takes.save(result.take, result.report, recording);
    // Saving the take now commits its mastery exactly once, before any sync.
    expect(result.mastery.rounds).toBe(3);
    expect(result.mastery.tokens[0]?.cleanStreak).toBe(3);
    expect(await laptop.scripts.mastery(stored.script.id)).toEqual(result.mastery);
    await laptop.settings.update((settings) => { settings.recordings.clearDeletedAfterDays = 7; });

    const pushed = await laptop.sync.syncNow();
    expect(pushed.errors).toBe(0);
    expect(pushed.pushed).toBeGreaterThan(0);

    const pulled = await tablet.sync.syncNow();
    expect(pulled.errors).toBe(0);
    expect(pulled.pulled).toBeGreaterThan(0);

    expect((await tablet.scripts.all()).map(scriptFields)).toEqual([scriptFields(stored)]);
    expect((await tablet.takes.takes(stored.script.id)).map((t) => t.id)).toEqual([take.id]);
    const detail = await tablet.takes.detail(take.id);
    const report = await tablet.takes.report(take.id);
    const saved = await laptop.takes.detail(take.id);
    expect(saved?.audioFileName).toMatch(/\.m4a$/);
    expect(detail && TakeDetail.encode(detail)).toEqual(saved && TakeDetail.encode(saved));
    expect(saved && TakeDetail.encode({ ...saved, audioFileName: undefined })).toEqual(TakeDetail.encode(result.take));
    expect(report && TakeReport.encode(report)).toEqual(TakeReport.encode(result.report));
    const mastery = await tablet.scripts.mastery(stored.script.id);
    expect(mastery && MasterySnapshot.encode(mastery)).toEqual(MasterySnapshot.encode(result.mastery));
    expect((await tablet.settings.settings()).recordings.clearDeletedAfterDays).toBe(7);

    const audio = await tablet.sync.ensureAudio(take.id);
    expect(new Uint8Array(await audio.arrayBuffer())).toEqual(new Uint8Array(await recording.arrayBuffer()));

    const edited = await tablet.scripts.update(stored.script.id, {
      title: "Pitch",
      body: "Good morning judges. Today I want to tell you about a problem every student shares.",
    });
    await tablet.takes.delete(take.id);
    expect((await tablet.sync.syncNow()).errors).toBe(0);
    expect((await laptop.sync.syncNow()).errors).toBe(0);

    const back = await laptop.scripts.script(stored.script.id);
    expect(scriptFields(back)).toEqual(scriptFields(edited));
    expect(await laptop.takes.takes(stored.script.id)).toEqual([]);
    expect((await laptop.takes.deletedTakes(stored.script.id)).map((t) => t.id)).toEqual([take.id]);
    // The tablet's edit changed one word, so the mastery follows the script to its new revision on the laptop.
    const remapped = await laptop.scripts.mastery(stored.script.id);
    expect(remapped?.revision).toBe(Script.revision(edited.script));
  });
});
