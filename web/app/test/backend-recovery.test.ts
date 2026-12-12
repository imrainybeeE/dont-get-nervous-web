import "../src/backend/services.ts";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, expect, test, vi } from "vitest";
import { Backend, type BackendOptions } from "../src/backend/Backend.ts";
import { RehearsalLocks } from "../src/backend/RehearsalRecovery.ts";
import { LocalRehearsalCheckpointStore, ManualSessionClock, RehearsalSession, type RehearsalCheckpoint } from "../../src/Rehearsal/index.ts";
import { TakeMode } from "../../src/RehearsalAnalysis/index.ts";
import { HeardWord } from "../../src/ScriptTracking/index.ts";
import { RecordingJournal } from "../../src/Support/RecordingJournal.ts";
import { GoogleDriveRemoteStore, GoogleTimeoutError } from "../../src/GoogleSync/index.ts";
import { FakeBrowser } from "../../test/SpeechIO/FakeBrowser.ts";

const opened: Backend[] = [];
async function open(options: BackendOptions) {
  const backend = await Backend.open(options);
  opened.push(backend);
  return backend;
}
afterEach(() => {
  for (const backend of opened.splice(0)) backend.close();
  vi.restoreAllMocks();
});

test("live checkpoints are excluded in a second backend and normal save acknowledges only after commit", async () => {
  const indexedDB = new IDBFactory();
  const store = new LocalRehearsalCheckpointStore(indexedDB);
  const clock = new ManualSessionClock();
  const backend = await open({ indexedDB, clock });
  await backend.settings.update(settings => { settings.recordings.keepAudio = false; });
  await backend.setSpeechConsent("allowed");
  const {script} = await backend.scripts.create({title:"Speech", body:"Good morning.", language:"en", strictness:"verbatim"});
  const browser = new FakeBrowser({noAvailabilityAPI:true});
  const session = await backend.createRehearsalSession(script.id, TakeMode.fullRun, {platform:browser.platform});
  await session.start();
  expect(session.phase).toBe("listening");
  clock.advance(1);
  session.handle({kind:"final", at:0.8, words:[HeardWord.make("Good",0.2,0.5)]});
  await session.flushCheckpoint();
  expect((await store.load()).map(value => value.takeID)).toEqual([session.takeID]);
  const other = await open({ indexedDB });
  expect(other.recoveredRehearsals).toEqual([]);
  await expect(other.discardRecoveredRehearsal(session.takeID)).rejects.toThrow("another tab");
  const result = await session.finish();
  const failure = vi.spyOn(backend.takes,"save").mockRejectedValueOnce(new Error("disk failed"));
  await expect(backend.saveRehearsal(result)).rejects.toThrow("disk failed");
  expect(await store.load()).toHaveLength(1);
  failure.mockRestore();
  await backend.saveRehearsal(result);
  expect(await store.load()).toEqual([]);
  await other.refreshRehearsalRecovery();
  expect(other.recoveredRehearsals).toEqual([]);
});

async function seed(indexedDB: IDBFactory) {
  const backend = await open({indexedDB});
  const {script} = await backend.scripts.create({title:"Speech",body:"Good morning.",language:"en"});
  const demo = await backend.createRehearsalSession(script.id, TakeMode.fullRun, {demo:true});
  await demo.start();
  const {recordingSegments: _, ...result} = await demo.finish();
  const store = new LocalRehearsalCheckpointStore(indexedDB);
  expect(await store.load()).toEqual([]);
  const checkpoint: RehearsalCheckpoint = {
    version:1,takeID:result.take.id,phase:"finished",cursor:0,result,
    recordingFileName:"pending-recording",recordingStretches:1,finishedRecordingParts:1,
  };
  await store.save(checkpoint);
  return {backend,script,checkpoint,store,journal:new RecordingJournal(indexedDB)};
}

test.each(["complete","raw","undecodable","interrupted","missing part","unsupported container"] as const)(
  "recovery preserves the original take and revision with %s audio", async kind => {
    const indexedDB = new IDBFactory();
    const {backend,script,checkpoint,store,journal} = await seed(indexedDB);
    const identity = {takeID:checkpoint.takeID,scriptID:script.id,startedAt:checkpoint.result.take.startedAt,stretch:0};
    const audio = new Blob([kind === "undecodable" ? "bad" : "tone:1"],{type:kind==="unsupported container"?"audio/webm":"audio/wav"});
    if (kind === "raw") await journal.checkpoint(identity,0,0,audio);
    else await journal.finalizePart(identity,0,audio);
    if (kind === "interrupted") await store.save({...checkpoint,phase:"interrupted",finishedRecordingParts:undefined});
    if (kind === "missing part") await store.save({...checkpoint,finishedRecordingParts:2});
    await backend.scripts.update(script.id,{body:"Revised speech."});
    const recovered = await open({indexedDB,recoveryAudioPlatform:new FakeBrowser().platform});
    expect(recovered.recoveredRehearsals.map(value => value.checkpoint.takeID)).toEqual([checkpoint.takeID]);
    const changed = vi.fn();
    recovered.subscribe(changed);
    const fail = vi.spyOn(recovered.takes,"save").mockRejectedValueOnce(new Error("disk failed"));
    await expect(recovered.saveRecoveredRehearsal(checkpoint.takeID)).rejects.toThrow("disk failed");
    expect(await store.load()).toHaveLength(1);
    expect(await journal.recover()).toHaveLength(1);
    fail.mockRestore();
    const saved = await recovered.saveRecoveredRehearsal(checkpoint.takeID);
    expect(saved.id).toBe(checkpoint.takeID);
    expect((await recovered.takes.detail(saved.id))?.revision).toBe(checkpoint.result.take.revision);
    expect(saved.hasAudio).toBe(kind === "complete");
    expect(recovered.recoveredRehearsals).toEqual([]);
    expect(await store.load()).toEqual([]);
    expect(await journal.recover()).toEqual([]);
    expect(changed).toHaveBeenCalled();
    await expect(recovered.saveRecoveredRehearsal(saved.id)).rejects.toThrow();
  }
);

test("saved tombstones are excluded and explicit discard clears both journals without creating a take", async () => {
  const indexedDB = new IDBFactory();
  const {backend,script,checkpoint,store,journal} = await seed(indexedDB);
  const saved = await backend.takes.save(checkpoint.result.take,checkpoint.result.report,undefined);
  await backend.takes.delete(saved.id);
  const other = await open({indexedDB});
  expect(other.recoveredRehearsals).toEqual([]);
  const demo = await backend.createRehearsalSession(script.id,TakeMode.fullRun,{demo:true});
  const {recordingSegments: _, ...result} = await demo.finish();
  await store.save({...checkpoint,takeID:result.take.id,result});
  await journal.finalizePart({takeID:result.take.id,scriptID:script.id,startedAt:result.take.startedAt,stretch:0},0,new Blob(["tone:1"],{type:"audio/wav"}));
  await other.refreshRehearsalRecovery();
  expect(other.recoveredRehearsals.map(value => value.checkpoint.takeID)).toEqual([result.take.id]);
  await other.discardRecoveredRehearsal(result.take.id);
  expect(other.recoveredRehearsals).toEqual([]);
  expect(await other.takes.detail(result.take.id)).toBeUndefined();
  expect(await journal.recover()).toEqual([]);
  expect((await store.load()).map(value=>value.takeID)).toEqual([saved.id]);
});

test("Drive gets an explicit fetch override only when the caller injects it", async () => {
  const injected: typeof fetch = vi.fn(async () => {throw new Error("Unexpected fetch");});
  const factory = vi.spyOn(GoogleDriveRemoteStore,"forCurrentAccount").mockImplementation(async () => ({
    store:new GoogleDriveRemoteStore({accessToken:async()=>{throw new Error("Unexpected token request");}}),
    account:{email:"test@example.test"},
  }));
  for (const fetch of [undefined,injected]) {
    const backend = await open({indexedDB:new IDBFactory(),fetch});
    const auth = backend.createGoogleAuth({clientID:"test.apps.googleusercontent.com"});
    vi.spyOn(auth,"currentAccount","get").mockReturnValue(Promise.resolve({email:"test@example.test"}));
    expect(await backend.startSync(auth)).toBeDefined();
    expect(factory).toHaveBeenLastCalledWith(auth,fetch);
  }
  expect(injected).not.toHaveBeenCalled();
});

test("discarding a live rehearsal settles capture, removes both journals and releases its ownership", async () => {
  const indexedDB = new IDBFactory();
  const clock = new ManualSessionClock();
  const backend = await open({indexedDB,clock});
  await backend.settings.update(settings=>{settings.recordings.keepAudio=false;});
  await backend.setSpeechConsent("allowed");
  const {script} = await backend.scripts.create({title:"Speech",body:"Good morning.",language:"en"});
  const session = await backend.createRehearsalSession(script.id,TakeMode.fullRun,{platform:new FakeBrowser({noAvailabilityAPI:true}).platform});
  await session.start();
  await session.flushCheckpoint();
  const store = new LocalRehearsalCheckpointStore(indexedDB), journal = new RecordingJournal(indexedDB);
  const checkpoint = (await store.load())[0];
  expect(checkpoint?.takeID).toBe(session.takeID);
  if (!checkpoint) throw new Error("Missing live checkpoint");
  await journal.finalizePart({takeID:session.takeID,scriptID:script.id,startedAt:checkpoint.result.take.startedAt,stretch:0},0,new Blob(["tone:1"],{type:"audio/wav"}));
  await backend.discardRehearsal(session.takeID);
  expect(session.phase).toBe("finished");
  expect(await store.load()).toEqual([]);
  expect(await journal.recover()).toEqual([]);
  expect(await backend.takes.detail(session.takeID)).toBeUndefined();
});

test("overlapping recovery refreshes keep the available result", async () => {
  const indexedDB = new IDBFactory();
  const {backend,checkpoint} = await seed(indexedDB);
  await Promise.all([backend.refreshRehearsalRecovery(),backend.refreshRehearsalRecovery()]);
  expect(backend.recoveredRehearsals.map(value=>value.checkpoint.takeID)).toEqual([checkpoint.takeID]);
});

test("a recovery decision waits for the facade's own scan, rather than mistaking it for another tab", async () => {
  const indexedDB = new IDBFactory();
  const {backend,checkpoint,store} = await seed(indexedDB);
  const recover = await import("../../src/Rehearsal/index.ts");
  const original = recover.RehearsalSession.recoverInterrupted;
  let entered!: () => void, resume!: () => void;
  const scanning = new Promise<void>(resolve => {entered = resolve;});
  const gate = new Promise<void>(resolve => {resume = resolve;});
  vi.spyOn(recover.RehearsalSession,"recoverInterrupted").mockImplementationOnce(async (...args) => {
    entered();
    await gate;
    return original.call(recover.RehearsalSession,...args);
  });
  const refresh = backend.refreshRehearsalRecovery();
  await scanning;
  const discard = backend.discardRecoveredRehearsal(checkpoint.takeID);
  resume();
  await Promise.all([refresh,discard]);
  expect(await store.load()).toEqual([]);
  expect(backend.recoveredRehearsals).toEqual([]);
});

test("a failed sync notifies facade observers with the original Drive timeout reason", async () => {
  const backend = await open({indexedDB:new IDBFactory()});
  const auth = backend.createGoogleAuth({clientID:"test.apps.googleusercontent.com"});
  vi.spyOn(auth,"currentAccount","get").mockReturnValue(Promise.resolve({email:"test@example.test"}));
  const store = new GoogleDriveRemoteStore({accessToken:async()=>{throw new Error("Unexpected token request");}});
  vi.spyOn(GoogleDriveRemoteStore,"forCurrentAccount").mockResolvedValue({store,account:{email:"test@example.test"}});
  vi.spyOn(store,"changes").mockRejectedValueOnce(new GoogleTimeoutError())
    .mockResolvedValue({changed:[],removedIDs:[],nextToken:"next"});
  vi.spyOn(store,"list").mockResolvedValue([]);
  await backend.startSync(auth);
  const observed: string[][] = [];
  backend.subscribe(()=>observed.push([...backend.syncNetworkErrors]));
  await expect(backend.syncNow()).rejects.toBeInstanceOf(GoogleTimeoutError);
  expect(observed.at(-1)).toEqual(["Google Drive isn't responding, your work is saved on this device."]);
  await backend.syncNow();
  expect(observed.at(-1)).toEqual([]);
  expect(backend.syncNetworkErrors).toEqual([]);
});

test("closing the facade during a discard keeps ownership until both journals are cleared", async () => {
  const indexedDB = new IDBFactory();
  const backend = await open({indexedDB,clock:new ManualSessionClock()});
  await backend.settings.update(settings=>{settings.recordings.keepAudio=false;});
  await backend.setSpeechConsent("allowed");
  const {script} = await backend.scripts.create({title:"Speech",body:"Good morning.",language:"en"});
  const session = await backend.createRehearsalSession(script.id,TakeMode.fullRun,{platform:new FakeBrowser({noAvailabilityAPI:true}).platform});
  await session.start();
  await session.finish();
  const store = new LocalRehearsalCheckpointStore(indexedDB);
  const original = RehearsalSession.acknowledgeRecoveredTake;
  let entered!: () => void, resume!: () => void;
  const acknowledging = new Promise<void>(resolve=>{entered=resolve;});
  const gate = new Promise<void>(resolve=>{resume=resolve;});
  vi.spyOn(RehearsalSession,"acknowledgeRecoveredTake").mockImplementationOnce(async (...args)=>{
    entered();
    await gate;
    await original.call(RehearsalSession,...args);
  });
  const discard = backend.discardRehearsal(session.takeID);
  try {
    await acknowledging;
    backend.close();
    const other = await open({indexedDB});
    expect(await store.load()).toHaveLength(1);
    expect(other.recoveredRehearsals).toEqual([]);
    await expect(other.saveRecoveredRehearsal(session.takeID)).rejects.toThrow("another tab");
  } finally {
    resume();
    await discard;
  }
  expect(await store.load()).toEqual([]);
  const reopened = await open({indexedDB});
  expect(reopened.recoveredRehearsals).toEqual([]);
});

test("normal save respects ownership when a different facade holds the finished rehearsal", async () => {
  const indexedDB = new IDBFactory();
  const backend = await open({indexedDB,clock:new ManualSessionClock()});
  await backend.settings.update(settings=>{settings.recordings.keepAudio=false;});
  await backend.setSpeechConsent("allowed");
  const {script} = await backend.scripts.create({title:"Speech",body:"Good morning.",language:"en"});
  const session = await backend.createRehearsalSession(script.id,TakeMode.fullRun,{platform:new FakeBrowser({noAvailabilityAPI:true}).platform});
  await session.start();
  const result = await session.finish();
  backend.setDemoMode(true);
  const other = await open({indexedDB});
  await expect(other.saveRehearsal(result)).rejects.toThrow("another tab");
  expect(await other.takes.detail(session.takeID)).toBeUndefined();
  expect((await backend.saveRehearsal(result)).id).toBe(session.takeID);
  expect(await backend.takeLibrary(true).takes.detail(session.takeID)).toBeUndefined();
  expect(await other.takes.detail(session.takeID)).toBeDefined();
  expect((await other.saveRehearsal(result)).id).toBe(session.takeID);
});

test("Web Locks exclude another owner even without a shared in-memory registry", async () => {
  const a = new RehearsalLocks(new IDBFactory(),navigator.locks);
  const b = new RehearsalLocks(new IDBFactory(),navigator.locks);
  const takeID = crypto.randomUUID();
  const release = await a.tryAcquire(takeID);
  expect(release).toBeDefined();
  try { expect(await b.tryAcquire(takeID)).toBeUndefined(); }
  finally { await release?.(); }
  const next = await b.tryAcquire(takeID);
  expect(next).toBeDefined();
  await next?.();
});

test("concurrent recovered save and discard cannot race journal acknowledgement", async () => {
  const indexedDB = new IDBFactory();
  const {backend,checkpoint,store,journal,script} = await seed(indexedDB);
  await journal.finalizePart({takeID:checkpoint.takeID,scriptID:script.id,startedAt:checkpoint.result.take.startedAt,stretch:0},0,new Blob(["tone:1"],{type:"audio/wav"}));
  const other = await open({indexedDB,recoveryAudioPlatform:new FakeBrowser().platform});
  const original = other.takes.save.bind(other.takes);
  let entered!: () => void, resume!: () => void;
  const saving = new Promise<void>(resolve=>{entered=resolve;});
  const gate = new Promise<void>(resolve=>{resume=resolve;});
  vi.spyOn(other.takes,"save").mockImplementationOnce(async (...args)=>{
    entered();
    await gate;
    return original(...args);
  });
  const save = other.saveRecoveredRehearsal(checkpoint.takeID);
  try {
    await saving;
    await expect(backend.discardRecoveredRehearsal(checkpoint.takeID)).rejects.toThrow("another tab");
    expect(await store.load()).toHaveLength(1);
    expect(await journal.recover()).toHaveLength(1);
  } finally { resume(); }
  expect((await save).hasAudio).toBe(true);
  await expect(backend.discardRecoveredRehearsal(checkpoint.takeID)).rejects.toThrow();
  expect(await store.load()).toEqual([]);
  expect(await journal.recover()).toEqual([]);
});

test("an interrupted demo take is recovered only in demo mode, into the demo library; discarding one clears it", async () => {
  const indexedDB = new IDBFactory();
  const real = new LocalRehearsalCheckpointStore(indexedDB);
  const backend = await open({indexedDB});
  const {script} = await backend.scripts.create({title:"Speech",body:"Good morning judges. Today I want to tell you about a problem.",language:"en"});
  backend.setDemoMode(true);
  const heard = async (session: RehearsalSession) => {
    await session.start();
    for (let i = 0; i < 100 && session.tokens.every(token => token.status.kind === "pending"); i++) await new Promise(resolve => setTimeout(resolve, 20));
    await session.flushCheckpoint();
  };
  const interrupted = await backend.createRehearsalSession(script.id, TakeMode.fullRun, {demoSpeed: 40});
  await heard(interrupted);
  const discarded = await backend.createRehearsalSession(script.id, TakeMode.fullRun, {demoSpeed: 40});
  await heard(discarded);
  await backend.discardRehearsal(discarded.takeID);
  expect(await real.load()).toEqual([]);

  const reopened = await open({indexedDB});
  expect(reopened.recoveredRehearsals).toEqual([]);
  reopened.setDemoMode(true);
  await reopened.refreshRehearsalRecovery();
  expect(reopened.recoveredRehearsals.map(value => value.checkpoint.takeID)).toEqual([interrupted.takeID]);
  const saved = await reopened.saveRecoveredRehearsal(interrupted.takeID);
  expect(await reopened.takeLibrary(true).takes.detail(saved.id)).toBeDefined();
  expect(await reopened.takes.detail(saved.id)).toBeUndefined();
  expect(reopened.recoveredRehearsals).toEqual([]);
  await interrupted.finish().catch(() => undefined);
});
