import { IDBFactory } from "fake-indexeddb";
import { afterEach, expect, test, vi } from "vitest";
import { ReportBuilder, TakeDetail, TakeMode } from "../../src/RehearsalAnalysis/index.ts";
import { ScriptDocument, type Script } from "../../src/ScriptModel/index.ts";
import { TokenStatus } from "../../src/ScriptTracking/index.ts";
import { AudioStore, CoachStore, ScriptRepository, StorageError, TakeRepository, type CoachDatabase } from "../../src/Storage/index.ts";
import { FakeBrowser } from "../../test/SpeechIO/FakeBrowser.ts";
import { Backend } from "../src/backend/Backend.ts";
import { createTakePlayback, currentWordAt, TakePlaybackController, TakesController, type TakeLibrary } from "../src/data/takes.ts";

const backends: Backend[] = [];
const databases: CoachDatabase[] = [];
const players: TakePlaybackController[] = [];
afterEach(() => {
  for (const player of players.splice(0)) player.close();
  for (const backend of backends.splice(0)) backend.close();
  for (const database of databases.splice(0)) database.close();
  vi.useRealTimers();
});

function detailFor(script: Script): TakeDetail {
  const doc = new ScriptDocument(script);
  return TakeDetail.make({
    scriptID: script.id, revision: doc.revision, mode: TakeMode.fullRun, startedAt: new Date(),
    duration: 4, tokenTexts: doc.tokens.map(t => t.text), statuses: doc.tokens.map(() => TokenStatus.correct),
    visibility: doc.tokens.map(() => "shown"), outcomes: doc.tokens.map(() => "clean"),
    tokenTimes: doc.tokens.map((_, i) => i + 0.25), heardWords: [], extraWords: [], events: [], hints: [],
  });
}

const audio = new Blob(["fake"], { type: "audio/wav" });
async function openBackend(indexedDB = new IDBFactory()) {
  const backend = await Backend.open({ indexedDB, fetch: async () => { throw new Error("Unexpected network"); } });
  backends.push(backend);
  return backend;
}

async function setup() {
  const indexedDB = new IDBFactory();
  const backend = await openBackend(indexedDB);
  const { script } = await backend.scripts.create({ title: "Test", body: "One two three.", language: "en" });
  const detail = detailFor(script);
  const saved = await backend.takes.save(detail, ReportBuilder.report(detail, new ScriptDocument(script)), audio);
  const opened = await backend.takes.detail(saved.id);
  if (!opened) throw new Error("Missing saved take");
  return { backend, script, detail: opened, saved, indexedDB };
}

test("list, open, delete and undo are per tab; empty demo history never falls back to real takes", async () => {
  const { backend, script, detail } = await setup();
  const controller = new TakesController(backend, script.id);
  const stop = controller.subscribe(() => {});
  // StrictMode-style replay before the async query completes.
  stop();
  const unsubscribe = controller.subscribe(() => {});
  try {
    await controller.refresh();
    expect(controller.getSnapshot().rows.map(row => row.id)).toEqual([detail.id]);
    expect(controller.getSnapshot()).toBe(controller.getSnapshot());
    expect((await controller.open(detail.id))?.evidence.demo).toBe(false);
    expect(controller.getSnapshot().trends?.trend.points).toHaveLength(1);
    const demo = new TakesController(backend, script.id, true);
    await demo.refresh();
    // The demo library exists (Backend.takeLibrary) and holds none of the real takes.
    expect(demo.getSnapshot()).toMatchObject({ rows: [], trends: undefined });
    expect(demo.getSnapshot().message).toBeUndefined();
    expect(await demo.open(detail.id)).toBeUndefined();
    await demo.delete(detail.id);
    expect(await backend.takes.takes(script.id)).toHaveLength(1);
    const { script: other } = await backend.scripts.create({ title: "Other", body: "Another script.", language: "en" });
    const otherController = new TakesController(backend, other.id);
    expect(await otherController.open(detail.id)).toBeUndefined();
    await otherController.delete(detail.id);
    expect(await backend.takes.takes(script.id)).toHaveLength(1);
    await controller.delete(detail.id);
    expect(controller.getSnapshot().rows).toEqual([]);
    expect(controller.getSnapshot().undoTakeID).toBe(detail.id);
    expect(await controller.open(detail.id)).toBeUndefined();
    expect(await backend.takes.deletedTakes(script.id)).toHaveLength(1);
    await controller.undo();
    expect(controller.getSnapshot().rows).toHaveLength(1);
    expect(controller.getSnapshot().undoTakeID).toBeUndefined();
    expect(await backend.takes.localAudio(detail.id)).toBeDefined();
  } finally { unsubscribe(); }
});

test("a take deleted or restored from the report changes the Takes list for the same speech", async () => {
  const { backend, script, detail } = await setup();
  const sheet = new TakesController(backend, script.id), report = new TakesController(backend, script.id);
  const stopSheet = sheet.subscribe(() => {}), stopReport = report.subscribe(() => {});
  try {
    await Promise.all([sheet.refresh(), report.refresh()]);
    expect(sheet.getSnapshot().rows.map(row => row.id)).toEqual([detail.id]);
    await report.delete(detail.id);
    await vi.waitFor(() => expect(sheet.getSnapshot().rows).toEqual([]));
    await report.undo();
    await vi.waitFor(() => expect(sheet.getSnapshot().rows.map(row => row.id)).toEqual([detail.id]));
  } finally { stopSheet(); stopReport(); }
});

test("production demo history reads the live document and isolates saved evidence and mastery", async () => {
  const { backend, script, detail, indexedDB } = await setup();
  const realMastery = await backend.scripts.mastery(script.id);
  const history = new TakesController(backend, script.id, true);
  expect(await backend.takeLibrary(true).scripts.script(script.id)).toBeUndefined();
  await history.refresh();
  expect(history.getSnapshot()).toMatchObject({ rows: [], trends: undefined, message: undefined, loading: false });

  const session = await backend.createRehearsalSession(script.id, TakeMode.fullRun, { demo: true });
  const result = await session.finish();
  backend.setDemoMode(false);
  const saved = await backend.saveRehearsal(result);
  expect(await backend.scripts.mastery(script.id)).toEqual(realMastery);
  expect(await backend.takeLibrary(true).scripts.mastery(script.id)).toBeDefined();
  expect((await backend.takes.takes(script.id)).map(row => row.id)).toEqual([detail.id]);

  backend.close();
  const reopened = await openBackend(indexedDB);
  const demoHistory = new TakesController(reopened, script.id, true);
  await demoHistory.refresh();
  expect(demoHistory.getSnapshot().rows.map(row => [row.id, row.demo])).toEqual([[saved.id, true]]);
  // The take ended before a word was said, so it isn't a full run and the trend has no point for it.
  expect(demoHistory.getSnapshot().trends?.trend.points).toHaveLength(0);
  expect((await demoHistory.open(saved.id))?.evidence).toMatchObject({ demo: true, matchesScript: true });
  expect(await demoHistory.open(detail.id)).toBeUndefined();

  // History must not link evidence to the stale rehearsal snapshot after a real edit.
  await reopened.scripts.update(script.id, { body: "A completely different script." });
  await demoHistory.refresh();
  expect(demoHistory.getSnapshot().trends?.trend.points).toEqual([]);
  const historic = await demoHistory.open(saved.id);
  expect(historic?.evidence).toMatchObject({ demo: true, matchesScript: false, report: { duration: result.report.duration }, troublePositions: [] });
  await demoHistory.delete(saved.id);
  expect(demoHistory.getSnapshot()).toMatchObject({ rows: [], trends: undefined, message: undefined });
  await demoHistory.undo();
  expect(demoHistory.getSnapshot().rows.map(row => row.id)).toEqual([saved.id]);
  expect((await reopened.takes.takes(script.id)).map(row => row.id)).toEqual([detail.id]);
});

// Exercise adversarial library identities and identical take IDs independently of
// the production composition root, using actual separate named IndexedDB stores.
async function demoLibrary(indexedDB: IDBFactory): Promise<TakeLibrary> {
  const database = await CoachStore.open(indexedDB, "w10-demo-library-test");
  databases.push(database);
  return { demo: true, scripts: new ScriptRepository(database), takes: new TakeRepository(database, new AudioStore(database)) };
}

function integrated(backend: Backend, demo: TakeLibrary) {
  return Object.assign(backend, {
    takeLibrary: (isDemo: boolean): TakeLibrary => isDemo ? demo : { demo: false, scripts: backend.scripts, takes: backend.takes },
  });
}

test("library provenance survives reopening and toggling; identical IDs isolate reports, trends, playback, deletion and undo", async () => {
  const { backend, script, detail, indexedDB } = await setup();
  const demo = await demoLibrary(indexedDB);
  await demo.scripts.database.withContext(["setting", "script", "settings"], "readwrite", context =>
    demo.scripts.createIn(context, { title: script.title, body: script.body, language: script.language }, script.id));
  const demoDetail = { ...detail, audioFileName: undefined, duration: 12, visibility: detail.visibility.map(() => "hidden" as const) };
  await demo.takes.save(demoDetail, ReportBuilder.report(demoDetail, new ScriptDocument(script)), undefined);
  const extra = detailFor(script);
  await demo.takes.save(extra, ReportBuilder.report(extra, new ScriptDocument(script)), undefined);
  backend.close();
  demo.scripts.database.close();
  const reopened = integrated(await openBackend(indexedDB), await demoLibrary(indexedDB));
  const realHistory = new TakesController(reopened, script.id);
  const demoHistory = new TakesController(reopened, script.id, true);
  reopened.setDemoMode(true);
  await realHistory.refresh();
  await demoHistory.refresh();
  reopened.setDemoMode(false);
  expect(realHistory.getSnapshot().rows.map(row => [row.id, row.demo])).toEqual([[detail.id, false]]);
  expect(demoHistory.getSnapshot().rows.map(row => row.demo)).toEqual([true, true]);
  expect(realHistory.getSnapshot().trends?.trend.points).toHaveLength(1);
  expect(demoHistory.getSnapshot().trends?.trend.points).toHaveLength(2);
  const realTake = await realHistory.open(detail.id);
  const demoTake = await demoHistory.open(detail.id);
  if (!realTake || !demoTake) throw new Error("Missing take");
  expect(realTake.evidence).toMatchObject({ demo: false, report: { duration: 4, fromMemory: 0 } });
  expect(demoTake.evidence).toMatchObject({ demo: true, report: { duration: 12, fromMemory: 1 } });
  const browser = new FakeBrowser();
  const realPlayer = createTakePlayback(reopened, realTake, browser.platform);
  const demoPlayer = createTakePlayback(reopened, demoTake, browser.platform);
  players.push(realPlayer, demoPlayer);
  await realPlayer.load();
  await demoPlayer.download();
  expect(realPlayer.getSnapshot().status).toBe("ready");
  expect(demoPlayer.getSnapshot()).toMatchObject({ status: "noAudio", canDownload: false });
  expect(browser.elements).toHaveLength(1);
  await demoHistory.delete(detail.id);
  expect(await demoHistory.open(detail.id)).toBeUndefined();
  expect((await realHistory.open(detail.id))?.evidence.demo).toBe(false);
  await demoHistory.undo();
  expect((await demoHistory.open(detail.id))?.evidence.demo).toBe(true);
  await realHistory.delete(detail.id);
  expect(await realHistory.open(detail.id)).toBeUndefined();
  expect((await demoHistory.open(detail.id))?.evidence.demo).toBe(true);
  await realHistory.undo();
  expect((await realHistory.open(detail.id))?.evidence.demo).toBe(false);
});

test("a facade returning the real database as a demo library is rejected", async () => {
  const { backend, script, detail, indexedDB } = await setup();
  const alias = integrated(backend, { demo: true, scripts: backend.scripts, takes: backend.takes });
  const demo = new TakesController(alias, script.id, true);
  await demo.refresh();
  expect(demo.getSnapshot().rows).toEqual([]);
  expect(await demo.open(detail.id)).toBeUndefined();
  await demo.delete(detail.id);
  expect(await backend.takes.takes(script.id)).toHaveLength(1);
  const secondConnection = await CoachStore.open(indexedDB);
  databases.push(secondConnection);
  const duplicate = integrated(backend, {
    demo: true, scripts: new ScriptRepository(secondConnection),
    takes: new TakeRepository(secondConnection, new AudioStore(secondConnection)),
  });
  const other = new TakesController(duplicate, script.id, true);
  await other.refresh();
  expect(other.getSnapshot().rows).toEqual([]);
  expect(await other.open(detail.id)).toBeUndefined();
});

test("play, pause, seek and say word use actual playback time, including reordered timestamps", async () => {
  const { backend, detail } = await setup();
  const browser = new FakeBrowser({ elementDuration: 4 });
  const controller = new TakePlaybackController(backend, detail, browser.platform);
  players.push(controller);
  await controller.load();
  expect(controller.getSnapshot().status).toBe("ready");
  vi.useFakeTimers();
  const el = browser.elements[0]!;
  expect(controller.getSnapshot().currentWordIndex).toBeUndefined();
  controller.seek(1.4);
  expect(controller.getSnapshot().currentWordIndex).toBe(1);
  controller.play();
  expect(el.currentTime).toBe(1.4);
  el.currentTime = 2.5;
  await vi.advanceTimersByTimeAsync(50);
  expect(controller.getSnapshot().currentWordIndex).toBe(2);
  controller.pause();
  expect(el.playing).toBe(false);
  controller.sayWord(0);
  expect(el.currentTime).toBe(0.25);
  await Promise.resolve();
  el.currentTime = 1.25;
  await vi.advanceTimersByTimeAsync(50);
  expect(controller.getSnapshot().isPlaying).toBe(false);
  expect(currentWordAt([2, undefined, 0.5, 1], 0.9)).toBe(2);
  expect(currentWordAt([2, undefined, 0.5, 1], 2)).toBe(0);
  controller.close();
  expect(browser.revoked).toHaveLength(1);
});

test("no audio, signed-out remote audio, explicit download and failed download", async () => {
  const { backend, detail } = await setup();
  const browser = new FakeBrowser();
  let sync: { ensureAudio: (id: string) => Promise<Blob> } | undefined;
  const source = {
    deviceRemoved: false, accountSwitch: undefined, subscribe: () => () => {},
    takes: { localAudio: async () => undefined }, get syncEngine() { return sync; },
  };
  const make = (item: TakeDetail) => {
    const player = new TakePlaybackController(source, item, browser.platform);
    players.push(player);
    return player;
  };
  const missing = make({ ...detail, audioFileName: undefined });
  await missing.load();
  expect(missing.getSnapshot().status).toBe("noAudio");
  expect(missing.getSnapshot().message?.text).toMatch(/no audio/i);
  const remote = make(detail);
  await remote.load();
  expect(remote.getSnapshot()).toMatchObject({ status: "remoteAudio", canDownload: false });
  const download = vi.fn(async () => audio);
  sync = { ensureAudio: download };
  await remote.load();
  expect(remote.getSnapshot()).toMatchObject({ status: "remoteAudio", canDownload: true });
  expect(download).not.toHaveBeenCalled();
  await remote.download();
  expect(download).toHaveBeenCalledWith(detail.id);
  expect(remote.getSnapshot().status).toBe("ready");
  sync = { ensureAudio: async () => { throw StorageError.notFound(); } };
  const failed = make(detail);
  await failed.download();
  expect(failed.getSnapshot().status).toBe("error");
  expect(failed.getSnapshot().message).toBeDefined();
  expect(await backend.takes.localAudio(detail.id)).toBeDefined();
});

test("a demo recording reference cannot trigger a Drive download even if sync is available", async () => {
  const { detail } = await setup();
  const browser = new FakeBrowser();
  const ensureAudio = vi.fn(async () => audio);
  const source = {
    demo: true, deviceRemoved: false, accountSwitch: undefined, subscribe: () => () => {},
    takes: { localAudio: async () => undefined }, syncEngine: { ensureAudio },
  };
  const player = new TakePlaybackController(source, detail, browser.platform);
  players.push(player);
  await player.download();
  expect(player.getSnapshot()).toMatchObject({ status: "noAudio", canDownload: false });
  expect(ensureAudio).not.toHaveBeenCalled();
  expect(browser.elements).toHaveLength(0);
});

test("StrictMode replay retains one player; real unmount closes it and remount reloads", async () => {
  const { backend, detail } = await setup();
  const browser = new FakeBrowser();
  const controller = new TakePlaybackController(backend, detail, browser.platform);
  players.push(controller);
  const stop = controller.subscribe(() => {});
  stop();
  const second = controller.subscribe(() => {});
  await controller.load();
  expect(browser.elements).toHaveLength(1);
  expect(browser.revoked).toHaveLength(0);
  second();
  await Promise.resolve();
  expect(browser.revoked).toHaveLength(1);
  const third = controller.subscribe(() => {});
  await controller.load();
  expect(browser.elements).toHaveLength(2);
  third();
  await Promise.resolve();
  expect(browser.revoked).toHaveLength(2);
});

test("late remote download after unmount or an account change cannot create a player", async () => {
  const { detail } = await setup();
  const browser = new FakeBrowser();
  let resolve!: (blob: Blob) => void;
  const ensureAudio = vi.fn(() => new Promise<Blob>(done => { resolve = done; }));
  const sync = { ensureAudio };
  const source = {
    deviceRemoved: false, accountSwitch: undefined, subscribe: () => () => {},
    takes: { localAudio: async () => undefined },
    syncEngine: sync as typeof sync | undefined,
  };
  const controller = new TakePlaybackController(source, detail, browser.platform);
  players.push(controller);
  const first = controller.download();
  await vi.waitFor(() => expect(ensureAudio).toHaveBeenCalledTimes(1));
  controller.close();
  resolve(audio);
  await first;
  expect(controller.getSnapshot().status).toBe("idle");
  expect(browser.elements).toHaveLength(0);

  const second = controller.download();
  await vi.waitFor(() => expect(ensureAudio).toHaveBeenCalledTimes(2));
  source.syncEngine = undefined;
  resolve(audio);
  await second;
  expect(controller.getSnapshot()).toMatchObject({ status: "remoteAudio", canDownload: false });
  expect(browser.elements).toHaveLength(0);
});

test("take numbers stay put when an earlier take is deleted", async () => {
  const { backend, script, detail } = await setup();
  const later = { ...detailFor(script), startedAt: new Date(detail.startedAt.getTime() + 60_000) };
  const second = await backend.takes.save(later, ReportBuilder.report(later, new ScriptDocument(script)), audio);
  const controller = new TakesController(backend, script.id);
  await controller.refresh();
  expect(controller.getSnapshot().numbers).toEqual(new Map([[detail.id, 1], [second.id, 2]]));
  await controller.delete(detail.id);
  await controller.refresh();
  expect(controller.getSnapshot().rows.map(row => row.id)).toEqual([second.id]);
  expect(controller.getSnapshot().numbers.get(second.id)).toBe(2);
});
