import { expect, test, vi } from "vitest";
import { ChatMessage, JudgeExchange, JudgeQuestion } from "../../src/CoachAgent/index.ts";
import { AppSettings, Backup, DocumentRepository, InMemoryRemoteStore, JudgeSession, SecretItem } from "../../src/Storage/index.ts";
import { decodeData, decodeJSONBytes, encodeData, encodeJSONBytes, asObject, asArray, type JSONObject } from "../../src/Support/JSONCoding.ts";
import { newUUID } from "../../src/Support/UUID.ts";
import { deterministicID } from "../../src/Storage/DocumentRecords.ts";
import { recoveryEntry } from "../../src/Storage/DocumentProjection.ts";
import { encodeRecord, SyncDatabase } from "../../src/Storage/SyncDatabase.ts";
import { Context, SettingRecord } from "../../src/Storage/Schema.ts";
import { JSONCoding, StoredMastery } from "../../src/Storage/Values.ts";
import { Device, Sample, blobText } from "./TestSupport.ts";

const text = (value: string) => new TextEncoder().encode(value);
const file = (value: unknown) => new Blob([JSON.stringify(value)], {type: "application/json"});

test("restores a complete library and recordings into an empty database, with no duplicates", async () => {
  const source = await Device.make(), restored = await Device.make();
  const docs = new DocumentRepository(source.container), restoredDocs = new DocumentRepository(restored.container);
  try {
    await docs.initialize();
    const document = await docs.create({title: "School pitch", tabTitle: "English", body: Sample.body});
    const second = await docs.addTab(document.id, {title: "Malay", body: "Selamat pagi semua.", language: "ms"});
    await docs.reorderTabs(document.id, [second.script.id, document.tabs[0]!.script.id]);
    const script = document.tabs[0]!.script;
    await source.scripts.setTargetDuration(80, script.id);
    const {detail, report} = Sample.take(script, new Date("2026-12-10T11:00:00Z"));
    await source.takes.save(detail, report, Sample.audioFile());
    await source.settings.update(settings => { settings.newScripts.language = "zh"; settings.recordings.clearDeletedAfterDays = 99; });
    // Clean (already synced) records must also be included.
    await source.sync.syncNow();
    const backup = await new Backup(source.container).export({includeRecordings: true});
    const service = new Backup(restored.container);
    expect(await service.import(backup)).toMatchObject({recordingsRestored: 1});
    expect(await restoredDocs.list()).toEqual(await docs.list());
    expect(await restored.takes.report(detail.id)).toEqual(await source.takes.report(detail.id));
    expect(await restored.takes.detail(detail.id)).toEqual(await source.takes.detail(detail.id));
    expect(await restored.scripts.mastery(script.id)).toEqual(await source.scripts.mastery(script.id));
    expect(await restored.settings.settings()).toEqual(await source.settings.settings());
    expect(await blobText(await restored.takes.localAudio(detail.id))).toBe(await blobText(await source.takes.localAudio(detail.id)));
    const pending = await new SyncDatabase(restored.container).outgoing();
    expect(pending.length).toBeGreaterThan(0);
    expect(pending.every(record => record.remoteFileID === undefined)).toBe(true);
    expect(await service.import(backup)).toMatchObject({inserted: 0, updated: 0, recordingsRestored: 0});
    expect(await (await service.export({includeRecordings: true})).text()).toBe(await backup.text());
  } finally { docs.close(); restoredDocs.close(); source.container.close(); restored.container.close(); }
});

test("newer edits and Drive metadata survive import; losing script is recoverable once", async () => {
  const source = await Device.make(), target = await Device.make();
  const docs = new DocumentRepository(target.container);
  try {
    const {script} = await source.scripts.create({title: "Pitch", body: "Old draft"});
    const old = await new Backup(source.container).export();
    const service = new Backup(target.container);
    await service.import(old);
    await target.scripts.update(script.id, {body: "New draft"});
    // Exercise a clean local record with a real Drive identity as well as dirty edits.
    await target.sync.syncNow();
    const before = await target.scriptRecord(script.id);
    await service.import(old);
    await service.import(old);
    expect(await target.scriptRecord(script.id)).toEqual(before);
    expect((await target.scripts.script(script.id))?.script.body).toBe("New draft");
    const entries = (await docs.recoveryEntries()).filter(entry => entry.reason === "conflictingScriptRevision");
    expect(entries).toHaveLength(1);
    expect(entries[0]?.evidence).toMatchObject({script: {id: script.id, body: "Old draft"}});
  } finally { docs.close(); source.container.close(); target.container.close(); }
});

test("a newer backup preserves the replaced local body and queues the winner", async () => {
  const source = await Device.make(), target = await Device.make();
  const docs = new DocumentRepository(target.container);
  try {
    const {script} = await source.scripts.create({title: "Pitch", body: "Original"});
    const service = new Backup(target.container);
    await service.import(await new Backup(source.container).export());
    await target.scripts.update(script.id, {body: "Local draft"});
    await target.sync.syncNow();
    const before = await target.scriptRecord(script.id);
    await source.scripts.update(script.id, {body: "Backup draft"});
    await source.setScriptUpdatedAt(new Date(before.updatedAt.getTime()+1000), script.id);
    await service.import(await new Backup(source.container).export());
    expect((await target.scripts.script(script.id))?.script.body).toBe("Backup draft");
    expect(await target.scriptRecord(script.id)).toMatchObject({needsUpload: true, remoteFileID: before.remoteFileID});
    expect(await docs.recoveryEntries()).toEqual(expect.arrayContaining([expect.objectContaining({
      reason: "conflictingScriptRevision", evidence: expect.objectContaining({script: expect.objectContaining({body: "Local draft"})}),
    })]));
  } finally { docs.close(); source.container.close(); target.container.close(); }
});

test("keys, tokens, unknown settings, and account bookkeeping never enter the file", async () => {
  const device = await Device.make();
  try {
    await new SecretItem(device.container, "ai", "provider").write(text("fake-test-secret"));
    await new SecretItem(device.container, "drive", "token").write(text("fake-test-token"));
    const sync = new SyncDatabase(device.container);
    await sync.bindAccount("private-account");
    await sync.setValue("private-cursor", "changesToken");
    const key = "ai.apiKey";
    await device.container.withContext(["setting"], "readwrite", context => context.put("setting", {
      id: SettingRecord.id(key), key, valueData: text('"fake-test-setting-secret"'), updatedAt: new Date(), needsUpload: true,
    }));
    const backup = await new Backup(device.container).export();
    const body = await backup.text();
    for (const sensitive of ["fake-test-secret", "fake-test-token", "private-account", "private-cursor", "ai.apiKey", "fake-test-setting-secret"]) {
      expect(body.includes(sensitive)).toBe(false);
    }
    expect(JSON.parse(body).records).toEqual([]);
  } finally { device.container.close(); }
});

test("bad files and unsupported versions are rejected before any write", async () => {
  const source = await Device.make(), target = await Device.make();
  try {
    await source.scripts.create({title: "Pitch", body: "Hello"});
    const sourceBackup = await new Backup(source.container).export();
    const valid = JSON.parse(await sourceBackup.text());
    const backup = new Backup(target.container);
    await expect(backup.import(new Blob(["not JSON"]))).rejects.toThrow(/invalid or damaged/);
    await expect(backup.import(file({...valid, version: 0}))).rejects.toThrow(/version is not supported/);
    await expect(backup.import(file({...valid, records: [...valid.records, {envelope: {kind: "script"}, variants: []}]}))).rejects.toThrow(/invalid or damaged/);
    await expect(backup.import(file({...valid, records: [...valid.records, ...valid.records]}))).rejects.toThrow(/invalid or damaged/);
    expect(await target.scripts.all()).toEqual([]);
  } finally { source.container.close(); target.container.close(); }
});

test("omitting recordings keeps the report; a later restore can fill missing audio", async () => {
  const source = await Device.make(), target = await Device.make();
  try {
    const {script} = await source.scripts.create({title: "Pitch", body: Sample.body});
    const {detail, report} = Sample.take(script, new Date());
    await source.takes.save(detail, report, Sample.audioFile());
    const exporter = new Backup(source.container), importer = new Backup(target.container);
    await importer.import(await exporter.export());
    expect(await target.takes.report(detail.id)).toEqual(report);
    expect(await target.takes.localAudio(detail.id)).toBeUndefined();
    expect(await importer.import(await exporter.export({includeRecordings:true}))).toMatchObject({recordingsRestored:1});
    expect(await blobText(await target.takes.localAudio(detail.id))).toBe("caff-fake-audio");
  } finally { source.container.close(); target.container.close(); }
});

test("retains unsaved drafts and quarantines a competing draft instead of overwriting", async () => {
  const source = await Device.make(), target = await Device.make();
  const docs = new DocumentRepository(source.container), there = new DocumentRepository(target.container);
  try {
    const {script} = await source.scripts.create({title: "Speech", body: "Saved draft"});
    await docs.stageDraft(script.id, {body: "Unsaved draft"});
    const importer = new Backup(target.container), exporter = new Backup(source.container);
    expect(await importer.import(await exporter.export())).toMatchObject({draftsRestored: 1});
    await there.stageDraft(script.id, {body: "Target draft"});
    await docs.stageDraft(script.id, {body: "Another source draft"});
    const backup = await exporter.export();
    await importer.import(backup);
    await importer.import(backup);
    const draft = await target.container.withContext(["documentDraft"], "readonly", ctx => ctx.get("documentDraft", script.id));
    expect(draft?.fields.body).toBe("Target draft");
    const conflicts = (await there.recoveryEntries()).filter(entry => entry.reason === "backupDraftConflict");
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]?.evidence).toMatchObject({draft: {fields: {body: "Another source draft"}}});
  } finally { docs.close(); there.close(); source.container.close(); target.container.close(); }
});

test("document operation conflicts remain quarantined and idempotent after restore", async () => {
  const source = await Device.make(), target = await Device.make();
  const docs = new DocumentRepository(source.container), there = new DocumentRepository(target.container);
  try {
    const doc = await docs.create({title: "Speech", body: "Hello"});
    const exporter = new Backup(source.container), importer = new Backup(target.container);
    await importer.import(await exporter.export());
    const op = (await source.container.withContext(["documentop"], "readonly", ctx => ctx.all("documentop"))).find(op => op.payload.action === "create");
    if (!op) throw new Error("Missing create operation");
    const original = encodeRecord("documentop", op);
    const variant = JSON.parse(new TextDecoder().decode(original));
    variant.payload.title = "Conflicting title";
    await new SyncDatabase(source.container).applyImmutableGroup([original, text(JSON.stringify(variant))], "test-drive-file");
    const backup = await exporter.export();
    await importer.import(backup);
    expect(await there.document(doc.id)).toMatchObject({recoveryRequired: true});
    expect(await importer.import(backup)).toMatchObject({inserted: 0, updated: 0});
    const record = await target.container.withContext(["documentop"], "readonly", ctx => ctx.get("documentop", op.id));
    expect(record?.conflicting).toHaveLength(2);
    expect(record?.needsUpload).toBe(false);
    expect(record?.remoteFileID).toBeUndefined();
    expect((await there.recoveryEntries()).some(entry => entry.reason === "lastVerifiedProjection")).toBe(true);
  } finally { docs.close(); there.close(); source.container.close(); target.container.close(); }
});

test("merges clean legacy mastery with independent takes using the sync recovery path", async () => {
  const source = await Device.make(), target = await Device.make();
  try {
    const {script} = await source.scripts.create({title: "Pitch", body: "One two three."});
    const exporter = new Backup(source.container), importer = new Backup(target.container);
    await importer.import(await exporter.export());
    const a = Sample.take(script, new Date("2026-12-10T11:00:00Z"));
    const b = Sample.take(script, new Date("2026-12-11T11:00:00Z"));
    await source.takes.save(a.detail, a.report, undefined);
    await target.takes.save(b.detail, b.report, undefined);
    await source.container.withContext(["mastery"], "readwrite", async context => {
      const record = await context.get("mastery", script.id);
      if (!record) throw new Error("Missing mastery");
      const legacy = JSONCoding.decode(StoredMastery.decode, record.masteryData);
      delete legacy.evidence;
      record.masteryData = JSONCoding.encode(StoredMastery.encode(legacy));
      record.updatedAt = new Date("2026-12-12T11:00:00Z");
      await context.put("mastery", record);
    });
    const backup = await exporter.export();
    await importer.import(backup);
    expect((await target.scripts.mastery(script.id))?.rounds).toBe(2);
    await importer.import(backup);
    expect((await target.scripts.mastery(script.id))?.rounds).toBe(2);
    expect(await target.takes.takes(script.id)).toHaveLength(2);
  } finally { source.container.close(); target.container.close(); }
});

test("a failed database write rolls back earlier imported records", async () => {
  const source = await Device.make(), target = await Device.make();
  try {
    await source.scripts.create({title: "Pitch", body: "Hello"});
    await source.settings.update(settings => {settings.newScripts.language = "ms";});
    const backup = await new Backup(source.container).export();
    const put = Context.prototype.put;
    const spy = vi.spyOn(Context.prototype, "put").mockImplementation(function (this: Context, store, record) {
      if (store === "setting") return Promise.reject(new DOMException("test storage full", "QuotaExceededError"));
      return put.call(this, store, record);
    });
    try {
      await expect(new Backup(target.container).import(backup)).rejects.toThrow(/No work was imported/);
    } finally { spy.mockRestore(); }
    expect(await target.scripts.all()).toEqual([]);
    expect((await target.settings.settings()).newScripts.language).toBe("en");
  } finally { source.container.close(); target.container.close(); }
});

test("older backup audio cannot resurrect a newer recording removal or take tombstone", async () => {
  const source = await Device.make(), target = await Device.make();
  try {
    const {script} = await source.scripts.create({title: "Pitch", body: Sample.body});
    const {detail, report} = Sample.take(script, new Date());
    await source.takes.save(detail, report, Sample.audioFile());
    const backup = await new Backup(source.container).export({includeRecordings: true});
    const importer = new Backup(target.container);
    await importer.import(backup);
    await target.takes.delete(detail.id);
    await target.settings.update(settings => {settings.recordings.clearDeletedAfterDays = 0;});
    await new SyncDatabase(target.container).clearExpiredRecordings(new Date(Date.now()+10000));
    const before = await target.container.withContext(["take"], "readonly", ctx => ctx.get("take", detail.id));
    expect(before?.deletedAt).toBeDefined();
    expect(before?.audioFileName).toBeUndefined();
    expect(await importer.import(backup)).toMatchObject({recordingsRestored: 0});
    const after = await target.container.withContext(["take"], "readonly", ctx => ctx.get("take", detail.id));
    expect(after).toEqual(before);
    expect(await target.audio.read(detail.id.toLowerCase()+".m4a")).toBeUndefined();
  } finally { source.container.close(); target.container.close(); }
});

test("coach and judge history round trip, but echoed device credentials block export", async () => {
  const source = await Device.make(), target = await Device.make();
  try {
    const {script} = await source.scripts.create({title: "Speech", body: "Hello everyone"});
    const thread = await source.chat.createThread(script.id, "Practice");
    const message = ChatMessage.make({role: "assistant", parts: [{kind: "text", text: "Try speaking slowly."}]});
    await source.chat.append(message, thread.id);
    const session = JudgeSession.make({scriptID: script.id, difficulty: "standard",
      exchanges: [JudgeExchange.make({question: JudgeQuestion.make("What is your idea?")})]});
    await source.judge.save(session);
    const exporter = new Backup(source.container);
    await new Backup(target.container).import(await exporter.export());
    expect(await target.chat.messages(thread.id)).toEqual(await source.chat.messages(thread.id));
    expect(await target.judge.sessions(script.id)).toEqual(await source.judge.sessions(script.id));
    const secret = "fake-local-coach-secret";
    await new SecretItem(source.container, "dontgetnervous.apikeys", "claude").write(text(secret));
    await source.chat.append(ChatMessage.make({role: "assistant", parts: [
      {kind: "text", text: secret.slice(0, 10)}, {kind: "text", text: secret.slice(10)},
    ]}), thread.id);
    await expect(exporter.export()).rejects.toThrow(/credential material/);
  } finally { source.container.close(); target.container.close(); }
});

test("nested imported settings, conversation metadata, judge data and recovery cannot carry credentials", async () => {
  const source = await Device.make(), target = await Device.make();
  try {
    const {script} = await source.scripts.create({title: "Speech", body: "Hello"});
    const thread = await source.chat.createThread(script.id, "Practice");
    await source.chat.append(ChatMessage.make({role: "assistant", parts: [{kind: "providerData", provider: "claude", json: "{}"}]}), thread.id);
    await source.judge.save(JudgeSession.make({scriptID: script.id, difficulty: "standard",
      exchanges: [JudgeExchange.make({question: JudgeQuestion.make("What is your idea?")})]}));
    await source.settings.update(s => {s.newScripts.accents = {en: "en-GB"};});
    const exporter = new Backup(source.container), importer = new Backup(target.container);
    const original = await (await exporter.export()).text();
    const altered = (kind: string, field: string, mutate: (payload: JSONObject) => void) => {
      const root = asObject(JSON.parse(original));
      const envelope = asArray(root.records).map(row => asObject(asObject(row).envelope)).find(row => row.kind === kind);
      if (!envelope) throw new Error("Missing test record");
      const payload = asObject(envelope.payload);
      const inner = asObject(decodeJSONBytes(decodeData(payload[field])));
      mutate(inner);
      payload[field] = encodeData(encodeJSONBytes(inner));
      return file(root);
    };
    const localSecret = "opaque-local-token-test";
    await new SecretItem(target.container, "dontgetnervous.google", "tokens").write(text(JSON.stringify({accessToken: localSecret})));
    const unsafe = [
      altered("setting", "valueData", value => { value.apiKey = "unknown-secret"; }),
      altered("message", "messageData", value => {
        const part = asObject(asArray(value.parts)[0]);
        asObject(part.providerData).json = '{"access\\u0054oken":"unknown-secret"}';
      }),
      altered("judge", "sessionData", value => {
        asObject(asObject(asArray(value.exchanges)[0]).question).text = localSecret;
      }),
    ];
    const recovery = asObject(JSON.parse(original));
    recovery.recovery = [{key: "unsafe", raw: '{"refreshToken":"unknown-secret"}', entries: []}];
    unsafe.push(file(recovery));
    for (const input of unsafe) {
      await expect(importer.import(input)).rejects.toThrow(/credential material/);
      expect(await target.scripts.all()).toEqual([]);
    }
    // Export uses the same nested validator even for a previously stored payload.
    await source.container.withContext(["documentMigration"], "readwrite", ctx => ctx.put("documentMigration", {
      key: "unsafe", raw: "", entries: [recoveryEntry("invalidEntry", {authorization: "unknown-secret"})],
    }));
    await expect(exporter.export()).rejects.toThrow(/credential material/);
  } finally { source.container.close(); target.container.close(); }
});

test("rejects truncated, misreferenced and duplicate recordings before any writes", async () => {
  const source = await Device.make(), target = await Device.make();
  try {
    const {script} = await source.scripts.create({title: "Speech", body: "One two three"});
    const {detail, report} = Sample.take(script, new Date());
    await source.takes.save(detail, report, Sample.audioFile());
    const original = await (await new Backup(source.container).export({includeRecordings:true})).text();
    const importer = new Backup(target.container);
    for (const mutate of [
      (row: JSONObject) => { row.bytes = encodeData(text("truncated")); },
      (row: JSONObject) => { row.takeID = newUUID(); },
      (row: JSONObject) => { row.name = "../recording.m4a"; },
      (row: JSONObject) => { row.bytes = ""; },
    ]) {
      const root = asObject(JSON.parse(original));
      mutate(asObject(asArray(root.recordings)[0]));
      await expect(importer.import(file(root))).rejects.toThrow(/invalid or damaged/);
    }
    const duplicate = asObject(JSON.parse(original));
    const recordings = asArray(duplicate.recordings);
    recordings.push(recordings[0]!);
    await expect(importer.import(file(duplicate))).rejects.toThrow(/invalid or damaged/);
    expect(await target.scripts.all()).toEqual([]);
  } finally { source.container.close(); target.container.close(); }
});

test("restored recordings queue for Drive without copying device consent", async () => {
  const remote = new InMemoryRemoteStore(), source = await Device.make(), target = await Device.make(remote, {uploadRecordings: false});
  try {
    const {script} = await source.scripts.create({title: "Speech", body: "One two three"});
    const {detail, report} = Sample.take(script, new Date());
    await source.takes.save(detail, report, Sample.audioFile());
    await AppSettings.setUploadRecordings(source.container, true);
    await AppSettings.setSpeechConsent(source.container, "allowed");
    const backup = await new Backup(source.container).export({includeRecordings:true});
    const importer = new Backup(target.container);
    await importer.import(backup);
    expect(await AppSettings.uploadRecordings(target.container)).toBe(false);
    expect(await AppSettings.speechConsent(target.container)).toBe("notAsked");
    await target.sync.syncNow();
    expect(remote.allFiles.some(f => f.properties.kind === "audio")).toBe(false);
    expect(await blobText(await target.takes.localAudio(detail.id))).toBe("caff-fake-audio");
    await AppSettings.setUploadRecordings(target.container, true);
    await importer.import(backup);
    expect(await AppSettings.uploadRecordings(target.container)).toBe(true);
    await target.sync.syncNow();
    expect(remote.allFiles.some(f => f.properties.kind === "audio")).toBe(true);
  } finally { source.container.close(); target.container.close(); }
});

test("recovery fingerprints deduplicate the same revision across devices and repeated exports", async () => {
  const a = await Device.make(), b = await Device.make();
  try {
    const {script} = await a.scripts.create({title: "Speech", body: "Lost body"});
    const key = "scriptConflictBody:" + deterministicID("dgn.scriptConflictBody.v1", {id: script.id, body: script.body});
  for (const [device, at] of [[a, "2026-12-10T00:00:00.000Z"], [b, "2026-12-11T00:00:00.000Z"]] as const) {
      const entry = recoveryEntry("conflictingScriptRevision", {script, updatedAt: at});
      await device.container.withContext(["documentMigration"], "readwrite", ctx => ctx.put("documentMigration", {
        key: device === a ? key : "scriptConflict:" + entry.id, raw: "", entries: [entry],
      }));
    }
    const exporter = new Backup(a.container), importer = new Backup(b.container);
    const backup = await exporter.export();
    await importer.import(backup);
    await importer.import(backup);
    await exporter.import(await importer.export());
    for (const device of [a,b]) {
      const entries = await device.container.withContext(["documentMigration"], "readonly", ctx => ctx.all("documentMigration"));
      expect(entries).toHaveLength(1);
    }
  } finally { a.container.close(); b.container.close(); }
});

test("mixed legacy outcomes preserve both observed cleans and misses without duplicate rounds", async () => {
  const source = await Device.make(), target = await Device.make();
  try {
    const {script} = await source.scripts.create({title: "Speech", body: "One two three."});
    const exporter = new Backup(source.container), importer = new Backup(target.container);
    await importer.import(await exporter.export());
    const a = Sample.take(script, new Date("2026-12-10T11:00:00Z"));
    const b = Sample.take(script, new Date("2026-12-11T11:00:00Z"), new Set([0]));
    await source.takes.save(a.detail, a.report, undefined);
    await target.takes.save(b.detail, b.report, undefined);
    await source.container.withContext(["mastery"], "readwrite", async ctx => {
      const record = await ctx.get("mastery", script.id);
      if (!record) throw new Error("Missing mastery");
      const legacy = JSONCoding.decode(StoredMastery.decode, record.masteryData);
      delete legacy.evidence;
      record.masteryData = JSONCoding.encode(StoredMastery.encode(legacy));
      await ctx.put("mastery", record);
    });
    const backup = await exporter.export();
    for (let i = 0; i < 3; i++) {
      await importer.import(backup);
      const mastery = await target.scripts.mastery(script.id);
      expect(mastery?.rounds).toBe(2);
      expect(mastery?.tokens[0]).toMatchObject({cleanTotal: 1, missTotal: 1});
      expect(await target.takes.takes(script.id)).toHaveLength(2);
    }
  } finally { source.container.close(); target.container.close(); }
});
