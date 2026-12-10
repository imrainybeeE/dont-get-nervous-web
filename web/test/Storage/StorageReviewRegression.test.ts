import { expect, test } from "vitest";
import { JudgeAnswer, JudgeExchange, JudgeQuestion } from "../../src/CoachAgent/index.ts";
import { FadeEngine, FadeSettings, MasterySnapshot } from "../../src/Memorise/index.ts";
import { ScriptDocument } from "../../src/ScriptModel/index.ts";
import { JudgeSession } from "../../src/Storage/JudgeRepository.ts";
import { InMemoryRemoteStore } from "../../src/Storage/InMemoryRemoteStore.ts";
import { asObject, decodeData, decodeJSONBytes, encodeData, encodeJSONBytes } from "../../src/Support/JSONCoding.ts";
import { SettingRecord } from "../../src/Storage/Schema.ts";
import { RecordKind } from "../../src/Storage/SyncedModel.ts";
import { SyncTime } from "../../src/Storage/Values.ts";
import { DocumentRepository } from "../../src/Storage/DocumentRepository.ts";
import { RemoteStoreError, type RemoteFile } from "../../src/Storage/Types.ts";
import { SyncDatabase } from "../../src/Storage/SyncDatabase.ts";
import { newUUID } from "../../src/Support/UUID.ts";
import { Device, Sample, blobText } from "./TestSupport.ts";

const make = async (device: Device) => (await device.scripts.create({ title: "Synthetic", body: "Hello world." })).script;

test("a losing offline script revision is preserved locally before applying the newer body", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const script = await make(a);
  await a.sync.syncNow(); await b.sync.syncNow();
  await a.scripts.update(script.id, { body: "First offline revision." });
  await b.scripts.update(script.id, { body: "Second offline revision." });
  await b.container.withContext(["script"], "readwrite", async c => {
    const record = (await c.get("script", script.id))!;
    record.updatedAt = new Date(Date.now() + 10000);
    await c.put("script", record);
  });
  await b.sync.syncNow();
  expect((await a.sync.syncNow()).conflicts).toBe(1);
  expect((await a.scripts.script(script.id))?.script.body).toBe("Second offline revision.");
  const documents = new DocumentRepository(a.container);
  try {
    const entries = await documents.recoveryEntries();
    expect(entries.filter(entry => entry.reason === "conflictingScriptRevision")).toMatchObject([
      {evidence: {script: {id: script.id, body: "First offline revision."}}},
    ]);
    await a.sync.syncNow();
    expect(await documents.recoveryEntries()).toEqual(entries);
    expect(remote.allFiles.every(file => file.properties.kind !== "documentMigration")).toBe(true);
  } finally { documents.close(); }
});

test("a malformed local take is quarantined without losing its bytes or blocking healthy history", async () => {
  const device = await Device.make(), script = await make(device);
  const bad = Sample.take(script, new Date()), good = Sample.take(script, new Date());
  await device.takes.save(bad.detail, bad.report, Sample.audioFile());
  await device.takes.save(good.detail, good.report, undefined);
  const bytes = new TextEncoder().encode("invalid JSON");
  await device.container.withContext(["take"], "readwrite", async c => {
    const record = (await c.get("take", bad.detail.id))!;
    record.detailData = bytes;
    await c.put("take", record);
  });
  expect(await device.takes.detail(bad.detail.id)).toBeUndefined();
  expect(await device.takes.report(bad.detail.id)).toBeUndefined();
  expect((await device.takes.takes(script.id)).map(t => t.id)).toEqual([good.detail.id]);
  expect((await device.takes.recentDetails(script.id, 1)).map(t => t.detail.id)).toEqual([good.detail.id]);
  expect(await device.container.withContext(["take"], "readonly", c => c.get("take", bad.detail.id)))
    .toMatchObject({quarantined:true, detailData:bytes});
  expect((await new SyncDatabase(device.container).outgoing()).some(r => r.id === bad.detail.id)).toBe(false);
  expect(await device.audio.fileExists(bad.detail.id.toLowerCase() + ".m4a")).toBe(true);
});

test("two takes apply their outcomes once despite stale session snapshots", async () => {
  const remote = new InMemoryRemoteStore(), device = await Device.make(remote), peer = await Device.make(remote);
  const script = await make(device);
  const document = new ScriptDocument(script), initial = MasterySnapshot.fresh(document);
  const first = Sample.take(script, new Date()), second = Sample.take(script, new Date(), new Set([0]));
  const save = async (take: typeof first) => {
    await device.takes.save(take.detail, take.report, undefined);
    await device.scripts.saveMastery(FadeEngine.applying(take.detail.outcomes, initial, document, FadeSettings.default), script.id);
  };
  await save(first); await save(second); await save(first);
  const mastery = await device.scripts.mastery(script.id);
  expect(mastery?.rounds).toBe(2);
  // A real miss resets the streak without erasing earlier clean evidence.
  // The retry of the earlier clean take cannot undo that reset.
  expect(mastery?.tokens[0]).toMatchObject({cleanTotal:1, missTotal:1, cleanStreak:0, lastOutcome:"missed"});
  expect(mastery?.tokens[1]).toMatchObject({cleanTotal:2, cleanStreak:2});
  expect((await device.sync.syncNow()).errors).toBe(0);
  expect((await peer.sync.syncNow()).errors).toBe(0);
  expect(await peer.scripts.mastery(script.id)).toEqual(mastery);
});

test("negative retention cannot purge a deleted recording", async () => {
  const remote = new InMemoryRemoteStore(), device = await Device.make(remote);
  const script = await make(device), {detail, report} = Sample.take(script, new Date());
  await device.takes.save(detail, report, Sample.audioFile());
  await device.sync.syncNow(); await device.takes.delete(detail.id);
  await device.settings.update(s => {s.recordings.clearDeletedAfterDays = -1;}).catch(() => undefined);
  await device.sync.syncNow();
  expect((await device.takes.deletedTakes(script.id))[0]?.hasAudio).toBe(true);
  expect(remote.allFiles.some(f => f.properties.kind === "audio")).toBe(true);
});

test("stale judge session cannot erase a synced answer", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const script = await make(a);
  const session = JudgeSession.make({ scriptID: script.id, difficulty: "standard", exchanges: [
    JudgeExchange.make({ question: JudgeQuestion.make("Why?", []) }),
  ] });
  await a.judge.save(session); await a.sync.syncNow(); await b.sync.syncNow();
  const stale = (await b.judge.sessions(script.id))[0]!;
  session.exchanges[0]!.answer = JudgeAnswer.make({ text: "Because", duration: 1 });
  await a.judge.save(session); await a.sync.syncNow(); await b.sync.syncNow();
  stale.exchanges.push(JudgeExchange.make({ question: JudgeQuestion.make("How?", []) }));
  await b.judge.save(stale); await b.sync.syncNow(); await a.sync.syncNow();
  for (const device of [a, b]) {
    const saved = (await device.judge.sessions(script.id))[0]!;
    expect(saved.exchanges[0]?.answer?.text).toBe("Because");
    expect(saved.exchanges).toHaveLength(2);
  }
});

test("a fresh device preserves judge answers from simultaneous physical files", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const script = await make(a);
  await a.sync.syncNow(); await b.sync.syncNow();
  const session = JudgeSession.make({scriptID:script.id,difficulty:"standard",exchanges:[
    JudgeExchange.make({question:JudgeQuestion.make("First?",[])}),
    JudgeExchange.make({question:JudgeQuestion.make("Second?",[])}),
  ]});
  const other = structuredClone(session);
  session.exchanges[0]!.answer = JudgeAnswer.make({text:"First answer",duration:1});
  other.exchanges[1]!.answer = JudgeAnswer.make({text:"Second answer",duration:1});
  await a.judge.save(session); await b.judge.save(other);
  remote.beforeNext("upload", async () => { await b.sync.syncNow(); });
  await a.sync.syncNow();
  expect(remote.allFiles.filter(f=>f.properties.kind==="judge")).toHaveLength(2);
  const fresh = await Device.make(remote);
  await fresh.sync.syncNow();
  expect((await fresh.judge.sessions(script.id))[0]?.exchanges.map(e=>e.answer?.text)).toEqual(["First answer","Second answer"]);
});

test("judge siblings arriving after pull are merged before the canonical file is overwritten", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote);
  const script = await make(a); await a.sync.syncNow();
  const session = JudgeSession.make({scriptID:script.id,difficulty:"standard",exchanges:[
    JudgeExchange.make({question:JudgeQuestion.make("First?",[])}),
    JudgeExchange.make({question:JudgeQuestion.make("Second?",[])}),
  ]});
  const other = structuredClone(session);
  session.exchanges[0]!.answer = JudgeAnswer.make({text:"First answer",duration:1});
  other.exchanges[1]!.answer = JudgeAnswer.make({text:"Second answer",duration:1});
  await a.judge.save(session);
  const local = (await new SyncDatabase(a.container).outgoing()).find(r=>r.kind==="judge")!;
  remote.beforeNext("list",async()=>{
    for (const [version, stamp] of [[other,local.updatedAt.getTime()-2],[session,local.updatedAt.getTime()-1]] as const) {
      const data = asObject(decodeJSONBytes(local.envelope)), updatedAt = SyncTime.text(new Date(stamp));
      data.updatedAt = updatedAt;
      asObject(data.payload).sessionData = encodeData(encodeJSONBytes(JudgeSession.encode(version)));
      await remote.upload(RecordKind.fileName("judge",session.id),encodeJSONBytes(data),"application/json",
        {kind:"judge",id:session.id.toLowerCase(),updatedAt,deleted:"0"},undefined);
    }
  });
  await a.sync.syncNow(); await a.sync.syncNow();
  const fresh = await Device.make(remote); await fresh.sync.syncNow();
  expect((await fresh.judge.sessions(script.id))[0]?.exchanges.map(e=>e.answer?.text)).toEqual(["First answer","Second answer"]);
});

test("concurrent setting creation retires duplicate physical files", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  await a.settings.update(s => { s.ai.judgeDifficulty = "gentle"; });
  await b.settings.update(s => { s.ai.judgeDifficulty = "tough"; });
  remote.beforeNext("upload", async () => { await b.sync.syncNow(); });
  await a.sync.syncNow();
  expect(remote.allFiles.filter(f => f.properties.kind === "setting")).toHaveLength(2);
  await b.sync.syncNow(); await a.sync.syncNow(); await b.sync.syncNow();
  expect(remote.allFiles.filter(f => f.properties.kind === "setting")).toHaveLength(1);
  expect((await a.settings.settings()).ai.judgeDifficulty).toBe((await b.settings.settings()).ai.judgeDifficulty);
});

test("purged recording is absent from detail and synced JSON", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const script = await make(a), {detail, report} = Sample.take(script, new Date());
  await a.takes.save(detail, report, Sample.audioFile());
  await a.sync.syncNow();
  await a.takes.delete(detail.id);
  await a.takes.purgeDeletedRecordings(new Date(Date.now() + 1000));
  expect((await a.takes.detail(detail.id))?.audioFileName).toBeUndefined();
  await a.sync.syncNow(); await b.sync.syncNow();
  expect((await b.takes.detail(detail.id))?.audioFileName).toBeUndefined();
  const file = remote.allFiles.find(f => f.properties.kind === "take")!;
  const payload = asObject(asObject(decodeJSONBytes(await remote.download(file))).payload);
  expect(asObject(decodeJSONBytes(decodeData(payload.detailData))).audioFileName).toBeUndefined();
});

test("restoration during a mature parent purge preserves the recording", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const script = await make(a), {detail, report} = Sample.take(script, new Date());
  await a.takes.save(detail, report, Sample.audioFile());
  await a.settings.update(s => { s.recordings.clearDeletedAfterDays = 0; });
  await a.sync.syncNow(); await b.sync.syncNow();
  await a.scripts.delete(script.id); await a.sync.syncNow(); await b.sync.syncNow();
  await b.scripts.restore(script.id);
  remote.beforeNext("metadata", async () => { await b.sync.syncNow(); });
  await a.sync.syncNow(); await a.sync.syncNow(); await b.sync.syncNow();
  expect((await a.scripts.script(script.id))?.deletedAt).toBeUndefined();
  expect(remote.allFiles.some(f => f.properties.kind === "audio")).toBe(true);
  expect((await a.takes.takes(script.id))[0]?.hasAudio).toBe(true);
});

test("restore inside remote DELETE recovers the only recording from a durable backup", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const script = await make(a), {detail, report} = Sample.take(script, new Date());
  await a.takes.save(detail, report, Sample.audioFile("original bytes"));
  await a.settings.update(s => {s.recordings.clearDeletedAfterDays = 0;});
  await a.sync.syncNow(); await a.scripts.delete(script.id); await a.sync.syncNow();
  await b.sync.syncNow(); await b.sync.syncNow();
  expect(await b.audio.fileExists(detail.id.toLowerCase() + ".m4a")).toBe(false);
  let interleaved = false;
  remote.beforeNext("delete", async () => {
    interleaved = true;
    await a.scripts.restore(script.id); await a.sync.syncNow();
  });
  await b.sync.syncNow();
  expect(interleaved).toBe(true);
  for (let i = 0; i < 3; i++) { await a.sync.syncNow(); await b.sync.syncNow(); }
  expect(remote.allFiles.some(f => f.properties.kind === "audio")).toBe(true);
  expect(await blobText(await b.sync.ensureAudio(detail.id))).toBe("original bytes");
});

test("a newer keep-forever retention policy arriving after pull prevents a mature parent purge", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote);
  const script = await make(a), {detail,report} = Sample.take(script,new Date());
  await a.takes.save(detail,report,Sample.audioFile("keep this recording"));
  await a.settings.update(s=>{s.recordings.clearDeletedAfterDays=0;});
  await a.sync.syncNow(); await a.scripts.delete(script.id); await a.sync.syncNow(); await a.sync.syncNow();
  const db = new SyncDatabase(a.container);
  expect(await db.parentPurge(detail.id)).toBeDefined();
  const setting = remote.allFiles.find(f=>f.name===RecordKind.fileName("setting",retentionID))!;
  const data = asObject(decodeJSONBytes(await remote.download(setting)));
  const updatedAt = SyncTime.text(new Date(Date.now()+10000));
  data.updatedAt = updatedAt;
  asObject(data.payload).valueData = encodeData(encodeJSONBytes(null));
  let interleaved = false;
  remote.beforeNext("list",async()=>{
    interleaved=true;
    await remote.upload(setting.name,encodeJSONBytes(data),"application/json",{...setting.properties,updatedAt},setting);
  });
  await a.sync.syncNow();
  expect(interleaved).toBe(true);
  expect(remote.allFiles.some(f=>f.properties.kind==="audio")).toBe(true);
  await a.sync.syncNow(); await a.sync.syncNow();
  expect((await a.settings.settings()).recordings.clearDeletedAfterDays).toBeUndefined();
  expect(await blobText(await a.takes.localAudio(detail.id))).toBe("keep this recording");
});

const retentionKey = "recordings.clearDeletedAfterDays";
const retentionID = SettingRecord.id(retentionKey);

test("wrong-ID retention cannot authorize automatic local cleanup", async () => {
  const d = await Device.make(), script = await make(d), {detail, report} = Sample.take(script, new Date());
  await d.takes.save(detail, report, Sample.audioFile()); await d.takes.delete(detail.id);
  await d.container.withContext(["setting"], "readwrite", c => c.put("setting", {
    id: newUUID(), key: retentionKey, valueData: encodeJSONBytes(0), updatedAt: new Date(), needsUpload: false,
  }));
  expect(await d.takes.clearExpiredRecordings(new Date(Date.now() + 1000))).toBe(0);
  expect(await d.takes.localAudio(detail.id)).toBeDefined();
});

test("malformed remote retention defers incoming audio removal until repaired", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const script = await make(a), {detail, report} = Sample.take(script, new Date());
  await a.takes.save(detail, report, Sample.audioFile()); await a.sync.syncNow(); await b.sync.syncNow();
  await b.sync.ensureAudio(detail.id);
  const take = remote.allFiles.find(f => f.properties.kind === "take")!;
  const data = asObject(decodeJSONBytes(await remote.download(take)));
  const payload = asObject(data.payload);
  delete payload.audioFileName;
  const updatedAt = SyncTime.text(new Date(Date.now() + 10000));
  data.updatedAt = updatedAt;
  await remote.upload(take.name, encodeJSONBytes(data), "application/json", {...take.properties, updatedAt}, take);
  const name = RecordKind.fileName("setting", retentionID);
  const properties = {kind:"setting", id:retentionID.toLowerCase(), updatedAt, deleted:"0"};
  const setting = {kind:"setting", id:retentionID, updatedAt, payload:{key:retentionKey, valueData:encodeData(encodeJSONBytes(-1))}};
  const bad = await remote.upload(name, encodeJSONBytes(setting), "application/json", properties, undefined);
  await b.sync.syncNow();
  expect(await b.takes.localAudio(detail.id)).toBeDefined();
  expect(remote.allFiles.some(f => f.properties.kind === "audio")).toBe(true);
  setting.payload.valueData = encodeData(encodeJSONBytes(0));
  await remote.upload(name, encodeJSONBytes(setting), "application/json", properties, bad);
  await b.sync.syncNow();
  expect(await b.takes.localAudio(detail.id)).toBeUndefined();
});

test("independent offline takes converge exactly once across repeated syncs", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const script = await make(a);
  await a.sync.syncNow(); await b.sync.syncNow();
  const first = Sample.take(script, new Date()), second = Sample.take(script, new Date(), new Set([0]));
  await a.takes.save(first.detail, first.report, undefined);
  await b.takes.save(second.detail, second.report, undefined);
  for (let i = 0; i < 3; i++) { await a.sync.syncNow(); await b.sync.syncNow(); }
  const fresh = await Device.make(remote); await fresh.sync.syncNow();
  for (const device of [a, b, fresh]) {
    expect(await device.takes.takes(script.id)).toHaveLength(2);
    const mastery = await device.scripts.mastery(script.id);
    expect(mastery?.rounds).toBe(2);
    expect(mastery?.tokens[0]?.cleanTotal).toBe(1);
    expect(mastery?.tokens[0]?.missTotal).toBe(1);
    expect(mastery?.tokens[1]?.cleanTotal).toBe(2);
    expect(mastery).toEqual(await a.scripts.mastery(script.id));
  }
});

test("independent offline takes preserve a shared nonzero mastery baseline", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const script = await make(a), document = new ScriptDocument(script);
  const clean = document.tokens.map(() => "clean" as const);
  const baseline = [1, 2].reduce(current => FadeEngine.applying(clean, current, document, FadeSettings.default), MasterySnapshot.fresh(document));
  await a.scripts.saveMastery(baseline, script.id);
  await a.sync.syncNow(); await b.sync.syncNow();
  expect(await b.scripts.mastery(script.id)).toEqual(baseline);
  const first = Sample.take(script, new Date()), second = Sample.take(script, new Date(), new Set([0]));
  await a.takes.save(first.detail, first.report, undefined);
  expect(await a.scripts.mastery(script.id)).toEqual(FadeEngine.applying(first.detail.outcomes, baseline, document, FadeSettings.default));
  await b.takes.save(second.detail, second.report, undefined);
  expect(await b.scripts.mastery(script.id)).toEqual(FadeEngine.applying(second.detail.outcomes, baseline, document, FadeSettings.default));
  for (let i = 0; i < 3; i++) { await a.sync.syncNow(); await b.sync.syncNow(); }
  const fresh = await Device.make(remote); await fresh.sync.syncNow();
  for (const device of [a, b, fresh]) {
    // Re-saving either take and submitting the old session snapshot cannot
    // discard the other take or count any of the baseline twice.
    await device.takes.save(first.detail, first.report, undefined);
    await device.scripts.saveMastery(FadeEngine.applying(first.detail.outcomes, baseline, document, FadeSettings.default), script.id);
    const mastery = await device.scripts.mastery(script.id);
    expect(mastery?.rounds).toBe(4);
    expect(mastery?.tokens[0]).toMatchObject({cleanTotal:3, missTotal:1});
    expect(mastery?.tokens[1]).toMatchObject({cleanTotal:4, cleanStreak:4});
    expect(mastery).toEqual(await a.scripts.mastery(script.id));
  }
});

test("interrupted DELETE retains recovery bytes and retry anchor across the next pull", async () => {
  class InterruptedRemote extends InMemoryRemoteStore {
    interrupted = false;
    override async delete(file: RemoteFile): Promise<void> {
      await super.delete(file);
      if (file.properties.kind === "audio" && !this.interrupted) {
        this.interrupted = true;
        throw new RemoteStoreError({kind:"network", message:"response lost"});
      }
    }
  }
  const remote = new InterruptedRemote(), a = await Device.make(remote), b = await Device.make(remote);
  const script = await make(a), {detail, report} = Sample.take(script, new Date());
  await a.takes.save(detail, report, Sample.audioFile("recovery"));
  await a.settings.update(s => {s.recordings.clearDeletedAfterDays = 0;});
  await a.sync.syncNow(); await a.scripts.delete(script.id); await a.sync.syncNow();
  await b.sync.syncNow(); await b.sync.syncNow(); await b.sync.syncNow();
  expect(remote.interrupted).toBe(true);
  expect(await b.audio.fileExists(detail.id.toLowerCase() + ".m4a")).toBe(true);
  await a.scripts.restore(script.id); await a.sync.syncNow();
  for (let i = 0; i < 3; i++) { await b.sync.syncNow(); await a.sync.syncNow(); }
  expect(await blobText(await a.sync.ensureAudio(detail.id))).toBe("recovery");
  expect(remote.allFiles.some(f => f.properties.kind === "audio")).toBe(true);
});

test.each(["-1", "1.5", "\"0\"", "true", "{}", "[]", "9007199254740992", "1e400", "invalid JSON"])(
  "malformed retention %s is inert locally, rejected on upload and quarantined on pull", async raw => {
    const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
    const script = await make(a), {detail, report} = Sample.take(script, new Date());
    await a.takes.save(detail, report, Sample.audioFile());
    await a.sync.syncNow(); await b.sync.syncNow(); await b.sync.ensureAudio(detail.id);
    await a.takes.delete(detail.id);
    await a.setTakeDeletedAt(new Date(0), detail.id);
    const bytes = new TextEncoder().encode(raw), stamp = new Date(Date.now() + 10000), updatedAt = SyncTime.text(stamp);
    await a.container.withContext(["setting"], "readwrite", c => c.put("setting", {
      id: retentionID, key: retentionKey, valueData: bytes, updatedAt: stamp, needsUpload: true,
    }));
    expect(await a.takes.clearExpiredRecordings()).toBe(0);
    expect(await new SyncDatabase(a.container).clearExpiredRecordings(new Date())).toEqual([]);
    expect((await a.sync.syncNow()).errors).toBeGreaterThan(0);
    expect(remote.allFiles.some(f => f.properties.kind === "setting")).toBe(false);
    await remote.upload(RecordKind.fileName("setting", retentionID),
      encodeJSONBytes({kind:"setting",id:retentionID,updatedAt,payload:{key:retentionKey,valueData:encodeData(bytes)}}),
      "application/json", {kind:"setting",id:retentionID.toLowerCase(),updatedAt,deleted:"0"}, undefined);
    expect((await b.sync.syncNow()).errors).toBeGreaterThan(0);
    expect(await b.takes.localAudio(detail.id)).toBeDefined();
    expect(remote.allFiles.some(f => f.properties.kind === "audio")).toBe(true);
  });

test("a fresh device merges simultaneous physical mastery files", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const script = await make(a); await a.sync.syncNow(); await b.sync.syncNow();
  const first = Sample.take(script, new Date()), second = Sample.take(script, new Date(), new Set([0]));
  await a.takes.save(first.detail, first.report, undefined); await b.takes.save(second.detail, second.report, undefined);
  // Hold A's mastery POST while B writes its independently created file.
  const upload = remote.upload.bind(remote);
  let interleaved = false;
  remote.upload = async (...args) => {
    if (args[3].kind === "mastery" && !interleaved) {
      interleaved = true; await b.sync.syncNow();
    }
    return upload(...args);
  };
  await a.sync.syncNow();
  expect(remote.allFiles.filter(f => f.properties.kind === "mastery")).toHaveLength(2);
  const fresh = await Device.make(remote); await fresh.sync.syncNow(); await fresh.sync.syncNow();
  const mastery = await fresh.scripts.mastery(script.id);
  expect(mastery?.rounds).toBe(2);
  expect(mastery?.tokens[0]?.cleanTotal).toBe(1);
  expect(mastery?.tokens[0]?.missTotal).toBe(1);
});

test("malformed retention arriving after pull blocks physical Drive deletion", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const script = await make(a), {detail, report} = Sample.take(script, new Date());
  await a.takes.save(detail, report, undefined); await a.sync.syncNow();
  const audio = await remote.upload("audio-" + detail.id.toLowerCase() + ".m4a",
    new TextEncoder().encode("retained"), "audio/mp4", {kind:"audio",id:detail.id.toLowerCase()}, undefined);
  const updatedAt = SyncTime.text(new Date());
  remote.beforeNext("list", async () => {
    await remote.upload(RecordKind.fileName("setting", retentionID),
      encodeJSONBytes({kind:"setting",id:retentionID,updatedAt,payload:{key:retentionKey,valueData:encodeData(encodeJSONBytes(-1))}}),
      "application/json", {kind:"setting",id:retentionID.toLowerCase(),updatedAt,deleted:"0"}, undefined);
  });
  expect((await b.sync.syncNow()).errors).toBeGreaterThan(0);
  expect(await remote.metadata(audio.id)).toBeDefined();
});

test("malformed retention on a noncanonical remote ID is quarantined before cleanup", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const script = await make(a), {detail, report} = Sample.take(script, new Date());
  await a.takes.save(detail, report, Sample.audioFile());
  await a.sync.syncNow(); await b.sync.syncNow(); await b.sync.ensureAudio(detail.id);
  await b.takes.delete(detail.id); await b.setTakeDeletedAt(new Date(0), detail.id);
  const id = newUUID(), updatedAt = SyncTime.text(new Date());
  await remote.upload(RecordKind.fileName("setting", id),
    encodeJSONBytes({kind:"setting",id,updatedAt,payload:{key:retentionKey,valueData:"!not-base64!"}}),
    "application/json",{kind:"setting",id:id.toLowerCase(),updatedAt,deleted:"0"},undefined);
  expect((await b.sync.syncNow()).errors).toBeGreaterThan(0);
  expect(await b.takes.localAudio(detail.id)).toBeDefined();
  expect(remote.allFiles.some(f => f.properties.kind === "audio")).toBe(true);
});

test.each(["restored parent", "invalid retention"])("final local cleanup preserves recovery bytes after %s", async reason => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote);
  const script = await make(a), {detail, report} = Sample.take(script, new Date());
  await a.takes.save(detail, report, Sample.audioFile("last backup"));
  await a.settings.update(s => {s.recordings.clearDeletedAfterDays = 0;});
  await a.sync.syncNow(); await a.scripts.delete(script.id); await a.sync.syncNow(); await a.sync.syncNow();
  const db = new SyncDatabase(a.container), purge = await db.parentPurge(detail.id), reference = await db.audioReference(detail.id);
  expect(purge).toBeDefined();
  expect(reference?.fileName).toBeUndefined();
  expect(await a.audio.fileExists(purge!.fileName)).toBe(true);
  if (reason === "restored parent") await a.scripts.restore(script.id);
  else await a.container.withContext(["setting"], "readwrite", async c => {
    const setting = (await c.get("setting", retentionID))!;
    setting.valueData = encodeJSONBytes(-1);
    await c.put("setting", setting);
  });
  // Emulate a local change after Drive DELETE returned and after the last
  // network-side parent check, immediately before the local commit.
  await db.clearDroppedAudioRemoteFile(detail.id, reference!.remoteFileID!);
  expect(await a.audio.fileExists(purge!.fileName)).toBe(true);
  expect(await blobText(await a.takes.localAudio(detail.id))).toBe("last backup");
});
