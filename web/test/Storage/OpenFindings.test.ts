import { expect, test } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { ScriptEditProposal } from "../../src/CoachAgent/index.ts";
import { FadeSettings, HintSettings, MasterySnapshot, TokenMastery } from "../../src/Memorise/index.ts";
import { ScriptDocument } from "../../src/ScriptModel/index.ts";
import { CoachStore, InMemoryRemoteStore, RemoteStoreError, ScriptRepository, SyncReport } from "../../src/Storage/index.ts";
import { distantPast, distantFuture } from "../../src/Storage/Values.ts";
import { newUUID } from "../../src/Support/UUID.ts";
import { Device, Sample, blobText, sleep } from "./TestSupport.ts";

const create = (d: Device) => d.scripts.create({ title: "Refill", body: Sample.body, language: "en" });
const ids = (records: { script: { id: string } }[]) => records.map((r) => r.script.id);

// Practice syncs apart from the script.
test("practising on another device keeps a text edit", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const { script } = await create(a);
  await a.sync.syncNow(); await b.sync.syncNow();
  const edited = Sample.body + " Thank you.";
  await a.scripts.update(script.id, { body: edited });
  await a.sync.syncNow();
  const oldDocument = new ScriptDocument(script);
  const practised = MasterySnapshot.make({
    revision: oldDocument.revision, tokens: oldDocument.tokens.map(() => TokenMastery.make({ cleanStreak: 3, cleanTotal: 3 })), rounds: 3,
  });
  await b.scripts.saveMastery(practised, script.id);
  const { script: other } = await b.scripts.create({ title: "Other", body: "Hello.", language: "en" });
  await b.scripts.reorder([other.id, script.id]);
  expect((await b.sync.syncNow()).conflicts).toBe(0);
  await a.sync.syncNow();
  const newDocument = new ScriptDocument(edited, "en");
  for (const d of [a, b]) {
    expect((await d.scripts.script(script.id))?.script.body).toBe(edited);
    const mastery = await d.scripts.mastery(script.id);
    expect(mastery).toBeDefined();
    if (!mastery) throw Error("missing mastery");
    expect(mastery.revision).toBe(newDocument.revision);
    expect(mastery.rounds).toBe(3);
    expect(mastery.tokens.slice(0, oldDocument.tokens.length).every((token) => token.cleanStreak === 3)).toBe(true);
    for (const token of mastery.tokens.slice(oldDocument.tokens.length)) expect(token).toEqual(TokenMastery.make());
  }
  expect(ids(await a.scripts.all())).toEqual([script.id, other.id]);
  expect(ids(await b.scripts.all())).toEqual([other.id, script.id]);
});

test("scripts arriving from sync follow this devices own in creation order", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const { script: mine } = await b.scripts.create({ title: "Mine", body: "Mine.", language: "en" });
  const created: string[] = [];
  for (let index = 1; index <= 5; index++) {
    await sleep(2);
    const { script } = await a.scripts.create({ title: `Script ${index}`, body: `Number ${index}.`, language: "en" });
    created.push(script.id);
  }
  await a.scripts.reorder([...created].reverse());
  await a.sync.syncNow(); await b.sync.syncNow();
  expect(ids(await b.scripts.all())).toEqual([mine.id, ...created]);
  await a.sync.syncNow();
  expect(ids(await a.scripts.all())).toEqual([...created].reverse().concat(mine.id));
});

test("practising on another device keeps a delete", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const { script } = await create(a);
  await a.sync.syncNow(); await b.sync.syncNow();
  await a.scripts.delete(script.id); await a.sync.syncNow();
  await b.scripts.saveMastery(MasterySnapshot.fresh(new ScriptDocument(script)), script.id);
  await b.sync.syncNow(); await a.sync.syncNow();
  expect(await a.scripts.all()).toEqual([]);
  expect(await b.scripts.all()).toEqual([]);
});

test("mastery syncs as its own record", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const { script } = await create(a);
  await a.sync.syncNow();
  const scriptStamp = (await a.scriptRecord(script.id)).updatedAt;
  const mastery = MasterySnapshot.fresh(new ScriptDocument(script));
  mastery.tokens[0] = TokenMastery.make({ cleanStreak: 1, cleanTotal: 1 });
  await a.scripts.saveMastery(mastery, script.id);
  expect((await a.scriptRecord(script.id)).updatedAt).toEqual(scriptStamp);
  expect(await a.sync.syncNow()).toEqual(SyncReport.make({ pushed: 1 }));
  expect(remote.allFiles.map((f) => f.name)).toContain(`mastery-${script.id.toLowerCase()}.json`);
  expect(await b.sync.syncNow()).toEqual(SyncReport.make({ pulled: 2 }));
  expect(await b.scripts.mastery(script.id)).toEqual(mastery);
});

test("version one script records split into their own records", async () => {
  // Exercise the equivalent persisted V2 state, including reopening the same IndexedDB.
  const factory = new IDBFactory(), name = "migration-" + newUUID();
  const db = await CoachStore.open(factory, name);
  const scripts = new ScriptRepository(db);
  const { script } = await scripts.create({ title: "Pitch", body: Sample.body, language: "en" });
  const document = new ScriptDocument(script);
  const mastery = MasterySnapshot.make({
    revision: document.revision, tokens: document.tokens.map(() => TokenMastery.make({ cleanStreak: 2, cleanTotal: 2 })), rounds: 2,
  });
  const fade = FadeSettings.make({ style: "wordsVanish" });
  const archivedAt = new Date(1800000000000);
  await scripts.saveMastery(mastery, script.id);
  await scripts.setFadeSettings(fade, script.id);
  await scripts.setTargetDuration(120, script.id);
  await scripts.archive(script.id);
  // Supply the original test's exact archive timestamp and clean script upload flag.
  await db.withContext(["script", "settings"], "readwrite", async (context) => {
    const record = await context.get("script", script.id);
    const settings = await context.get("settings", script.id);
    if (!record || !settings) throw Error("missing V2 records");
    record.needsUpload = false;
    settings.archivedAt = archivedAt;
    await context.put("script", record);
    await context.put("settings", settings);
  });
  db.close();
  const reopened = await CoachStore.open(factory, name);
  try {
    const restored = new ScriptRepository(reopened);
    expect(await restored.mastery(script.id)).toEqual(mastery);
    expect(await restored.fadeSettings(script.id)).toEqual(fade);
    expect((await restored.script(script.id))?.targetDuration).toBe(120);
    expect((await restored.script(script.id))?.archivedAt).toEqual(archivedAt);
    expect(await restored.all()).toEqual([]);
    const { record, masteryRecord, settingsRecord } = await reopened.withContext(["script", "mastery", "settings"], "readonly", async (context) => ({
      record: await context.get("script", script.id),
      masteryRecord: await context.get("mastery", script.id),
      settingsRecord: await context.get("settings", script.id),
    }));
    expect(record).toBeDefined();
    if (!record) throw Error("missing script");
    for (const key of ["masteryData", "fadeSettingsData", "targetDuration", "archivedAt"]) expect(record).not.toHaveProperty(key);
    expect(masteryRecord?.needsUpload).toBe(true);
    expect(settingsRecord?.needsUpload).toBe(true);
  } finally {
    reopened.close();
  }
});

test("settings changed on another device keep a text edit", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const { script } = await create(a);
  await a.sync.syncNow(); await b.sync.syncNow();
  const edited = Sample.body + " Thank you.";
  await a.scripts.update(script.id, { body: edited }); await a.sync.syncNow();
  const hints = HintSettings.make({ initialDelay: 5 });
  await b.scripts.setHintSettings(hints, script.id);
  await b.scripts.setTargetDuration(90, script.id);
  await b.scripts.archive(script.id);
  await b.sync.syncNow(); await a.sync.syncNow();
  for (const d of [a, b]) {
    const stored = await d.scripts.script(script.id);
    expect(stored?.script.body).toBe(edited);
    expect(stored?.archivedAt).toBeDefined();
    expect(stored?.targetDuration).toBe(90);
    expect(await d.scripts.hintSettings(script.id)).toEqual(hints);
  }
});

test("settings changed on another device keep a delete", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const { script } = await create(a);
  await a.sync.syncNow(); await b.sync.syncNow();
  await a.scripts.delete(script.id); await a.sync.syncNow();
  await b.scripts.setTargetDuration(90, script.id);
  await b.sync.syncNow(); await a.sync.syncNow();
  expect(await a.scripts.all()).toEqual([]);
  expect(await b.scripts.all()).toEqual([]);
});

test("purging during sync keeps a restore made on another device", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const { script } = await create(a), take = Sample.take(script, new Date());
  await a.takes.save(take.detail, take.report, Sample.audioFile());
  await a.takes.delete(take.detail.id);
  await a.sync.syncNow(); await b.sync.syncNow();
  await a.takes.restore(take.detail.id); await a.sync.syncNow();
  await b.settings.update((s) => { s.recordings.clearDeletedAfterDays = 0; });
  await b.sync.syncNow(); await a.sync.syncNow();
  expect((await a.takes.takes(script.id))[0]?.hasAudio).toBe(true);
  expect(await a.takes.localAudio(take.detail.id)).toBeDefined();
  expect((await b.takes.takes(script.id))[0]?.hasAudio).toBe(true);
  expect(remote.allFiles.some((f) => f.name.startsWith("audio-"))).toBe(true);
});

test("accepting an edit already in the text only marks it accepted", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const { script } = await create(a);
  const proposal = ScriptEditProposal.make({ scriptID: script.id, original: "plastic bottles", replacement: "plastic bottles and cans", reason: "More" });
  await a.chat.save(proposal, undefined);
  await a.sync.syncNow(); await b.sync.syncNow();
  await a.scripts.accept(proposal.id);
  remote.beforeNext("upload", async () => { throw new RemoteStoreError({ kind: "network", message: "offline" }); });
  expect((await a.sync.syncNow()).errors).toBe(1);
  await b.sync.syncNow();
  expect((await b.chat.pending(script.id)).map((p) => p.id)).toEqual([proposal.id]);
  const accepted = await b.scripts.accept(proposal.id);
  expect(accepted.script.body.split("and cans")).toHaveLength(2);
  expect(await b.chat.pending(script.id)).toEqual([]);
});

test("a deleted take never uploads its recording", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote);
  const { script } = await create(a), take = Sample.take(script, new Date());
  await a.takes.save(take.detail, take.report, Sample.audioFile());
  await a.takes.delete(take.detail.id);
  expect(await a.sync.syncNow()).toEqual(SyncReport.make({ pushed: 3 })); // script, take, mastery
  expect(remote.allFiles.every((f) => !f.name.startsWith("audio-"))).toBe(true);
});

test("purging a deleted takes recording removes it everywhere", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const { script } = await create(a), take = Sample.take(script, new Date());
  await a.takes.save(take.detail, take.report, Sample.audioFile());
  await a.sync.syncNow(); await b.sync.syncNow();
  const onB = await b.sync.ensureAudio(take.detail.id), onA = await a.takes.localAudio(take.detail.id);
  expect(onB).toBeDefined();
  expect(onA).toBeDefined();
  const name = take.detail.id.toLowerCase() + ".m4a", audioName = "audio-" + name;
  await a.takes.delete(take.detail.id);
  await a.settings.update((s) => { s.recordings.clearDeletedAfterDays = 0; });
  await a.sync.syncNow();
  expect(await a.audio.fileExists(name)).toBe(false);
  expect((await a.takes.deletedTakes(script.id))[0]?.hasAudio).toBe(false);
  expect(remote.content(audioName)).toBeUndefined();
  await b.sync.syncNow();
  expect(await b.audio.fileExists(name)).toBe(false);
  await expect(b.sync.ensureAudio(take.detail.id)).rejects.toMatchObject({ reason: { kind: "noAudio" } });
  expect(await a.sync.syncNow()).toEqual(SyncReport.make());
});

test("purging covers takes of a deleted script but not newer deletes", async () => {
  const d = await Device.make(), { script } = await create(d), take = Sample.take(script, new Date());
  await d.takes.save(take.detail, take.report, Sample.audioFile());
  await d.scripts.delete(script.id);
  expect(await d.takes.purgeDeletedRecordings(distantPast())).toBe(0);
  expect((await d.takes.takes(script.id))[0]?.hasAudio).toBe(true);
  expect(await d.takes.purgeDeletedRecordings(distantFuture())).toBe(1);
  expect((await d.takes.takes(script.id))[0]?.hasAudio).toBe(false);
});

test("accepting a proposal applies it once", async () => {
  const d = await Device.make(), { script } = await create(d);
  const proposal = ScriptEditProposal.make({ scriptID: script.id, original: "two hundred", replacement: "200", reason: "Shorter" });
  await d.chat.save(proposal, undefined);
  const accepted = await d.scripts.accept(proposal.id);
  const expected = Sample.body.replaceAll("two hundred", "200");
  expect(accepted.script.body).toBe(expected);
  expect(await d.chat.pending(script.id)).toEqual([]);
  await expect(d.scripts.accept(proposal.id)).rejects.toMatchObject({ reason: { kind: "proposalNotPending" } });
  expect((await d.scripts.script(script.id))?.script.body).toBe(expected);
});

test("a proposal whose text is missing or repeated no longer applies", async () => {
  const d = await Device.make(), { script } = await create(d);
  for (const original of ["recycling", "bottle"]) {
    const proposal = ScriptEditProposal.make({ scriptID: script.id, original, replacement: "x", reason: "Test" });
    await d.chat.save(proposal, undefined);
    await expect(d.scripts.accept(proposal.id)).rejects.toMatchObject({ reason: { kind: "proposalNoLongerApplies" } });
  }
  expect(await d.chat.pending(script.id)).toHaveLength(2);
  expect((await d.scripts.script(script.id))?.script.body).toBe(Sample.body);
});

test("importing a recording already in place keeps it", async () => {
  const d = await Device.make(), takeID = newUUID(), name = takeID.toLowerCase() + ".m4a";
  await d.audio.write(new TextEncoder().encode("speech"), name);
  const stored = await d.audio.read(name);
  expect(stored).toBeDefined();
  if (!stored) throw Error("missing recording");
  expect(await d.audio.importRecording(stored, takeID)).toBe(name);
  expect(await blobText(await d.audio.read(name))).toBe("speech");
  const newer = Sample.audioFile("newer speech");
  expect(await d.audio.importRecording(newer, takeID)).toBe(name);
  expect(await blobText(await d.audio.read(name))).toBe("newer speech");
  // Blobs have no external source file to unlink; the replacement is at the same IndexedDB key.
});
