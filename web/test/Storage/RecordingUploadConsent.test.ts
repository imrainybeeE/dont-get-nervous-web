import { expect, test, vi } from "vitest";
import { AppSettings } from "../../src/Storage/AppSettings.ts";
import { AudioStore } from "../../src/Storage/AudioStore.ts";
import { InMemoryRemoteStore } from "../../src/Storage/InMemoryRemoteStore.ts";
import { SecretItem } from "../../src/Storage/SecretVault.ts";
import { CoachStore, requestResult, SettingRecord } from "../../src/Storage/Schema.ts";
import { SyncDatabase } from "../../src/Storage/SyncDatabase.ts";
import { SyncEngine } from "../../src/Storage/SyncEngine.ts";
import { RemoteStoreError } from "../../src/Storage/Types.ts";
import { encodeData, encodeJSONBytes } from "../../src/Support/JSONCoding.ts";
import { Device, Sample, blobText, text } from "./TestSupport.ts";

// Every device starts with the app default: recordings stay on the device.
const off = { uploadRecordings: false };

const create = (device: Device) => device.scripts.create({ title: "Pitch", body: Sample.body, language: "en" });
const audioFiles = (remote: InMemoryRemoteStore) => remote.allFiles.filter(file => file.name.startsWith("audio-"));

test("recording upload consent defaults off even when local recording is enabled", async () => {
  const device = await Device.make(undefined, off);
  expect((await device.settings.settings()).recordings.keepAudio).toBe(true);
  expect(await AppSettings.uploadRecordings(device.container)).toBe(false);
  // A missing or malformed device-only value cannot grant consent.
  const item = new SecretItem(device.container, "dontgetnervous.device-settings", "uploadRecordings");
  await item.write(Uint8Array.of(1, 0));
  expect(await AppSettings.uploadRecordings(device.container)).toBe(false);
  await device.container.withContext(["secrets"], "readwrite", async context => {
    await requestResult(context.transaction.objectStore("secrets").put([1], ["dontgetnervous.device-settings", "uploadRecordings"]));
  });
  expect(await AppSettings.uploadRecordings(device.container)).toBe(false);
  await AppSettings.setUploadRecordings(device.container, "true" as unknown as boolean);
  expect(await AppSettings.uploadRecordings(device.container)).toBe(false);
});

test("older settings remain readable and cannot enable recording upload through synced fields", async () => {
  const device = await Device.make(undefined, off);
  const older = AppSettings.decode({ recordings: { keepAudio: true, clearDeletedAfterDays: 30 } });
  expect(older.recordings).toEqual(AppSettings.Recordings.make());
  await device.settings.update(settings => { settings.recordings.clearDeletedAfterDays = 7; });
  expect(await AppSettings.uploadRecordings(device.container)).toBe(false);
  const fields = AppSettings.fields(await device.settings.settings());
  fields.set("recordings.uploadRecordings", true);
  expect(AppSettings.fields(AppSettings.fromFields(fields)).has("recordings.uploadRecordings")).toBe(false);
  await AppSettings.setUploadRecordings(device.container, true);
  expect(await AppSettings.uploadRecordings(device.container)).toBe(true);
  expect(AppSettings.fields(await device.settings.settings()).has("recordings.uploadRecordings")).toBe(false);
  expect(await device.container.withContext(["setting"], "readonly", context => context.all("setting")))
    .toHaveLength(1);
});

test("takes and reports sync without consent while audio stays local", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote, off), b = await Device.make(remote, off);
  const { script } = await create(a), take = Sample.take(script, new Date());
  await a.takes.save(take.detail, take.report, Sample.audioFile("private voice"));
  expect((await a.sync.syncNow()).errors).toBe(0);
  expect(audioFiles(remote)).toEqual([]);
  expect(await blobText(await a.takes.localAudio(take.detail.id))).toBe("private voice");
  expect((await b.sync.syncNow()).errors).toBe(0);
  expect((await b.takes.takes(script.id)).map(t => t.id)).toEqual([take.detail.id]);
  expect(await b.takes.report(take.detail.id)).toEqual(await a.takes.report(take.detail.id));
  expect(await b.takes.localAudio(take.detail.id)).toBeUndefined();
  expect(await AppSettings.uploadRecordings(b.container)).toBe(false);
});

test("opt-in uploads the backlog once, revocation stops new uploads without removing existing audio", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote, off), b = await Device.make(remote, off);
  const { script } = await create(a);
  const first = Sample.take(script, new Date()), second = Sample.take(script, new Date());
  await a.takes.save(first.detail, first.report, Sample.audioFile("first"));
  await a.takes.save(second.detail, second.report, Sample.audioFile("second"));
  await a.sync.syncNow();
  expect(audioFiles(remote)).toEqual([]);
  await AppSettings.setUploadRecordings(a.container, true);
  // A fresh engine must read persisted device consent rather than a session flag.
  const sync = new SyncEngine({ container: a.container, remote, audioStore: a.audio, accountID: "student@example.com" });
  expect(await sync.syncNow()).toMatchObject({ pushed: 2, errors: 0 });
  const uploaded = audioFiles(remote);
  expect(uploaded).toHaveLength(2);
  expect(text(remote.content(`audio-${first.detail.id.toLowerCase()}.m4a`))).toBe("first");
  expect(text(remote.content(`audio-${second.detail.id.toLowerCase()}.m4a`))).toBe("second");
  const count = remote.operations.filter(op => op === "upload").length;
  expect((await sync.syncNow()).pushed).toBe(0);
  expect(remote.operations.filter(op => op === "upload")).toHaveLength(count);

  await AppSettings.setUploadRecordings(a.container, false);
  const third = Sample.take(script, new Date());
  await a.takes.save(third.detail, third.report, Sample.audioFile("third"));
  expect((await sync.syncNow()).errors).toBe(0);
  expect(audioFiles(remote)).toEqual(uploaded);
  expect(remote.operations).not.toContain("delete");
  expect(await blobText(await a.takes.localAudio(third.detail.id))).toBe("third");
  await b.sync.syncNow();
  expect(await AppSettings.uploadRecordings(b.container)).toBe(false);
  expect(await b.takes.report(third.detail.id)).toBeDefined();
  expect(await blobText(await b.sync.ensureAudio(first.detail.id))).toBe("first");
  expect(await blobText(await b.takes.localAudio(first.detail.id))).toBe("first");
  await AppSettings.setUploadRecordings(b.container, true);
  expect(await blobText(await b.sync.ensureAudio(first.detail.id))).toBe("first");
  expect((await b.sync.syncNow()).pushed).toBe(0);
  await AppSettings.setUploadRecordings(a.container, true);
  expect((await sync.syncNow()).pushed).toBe(1);
  expect(audioFiles(remote)).toHaveLength(3);
});

test("revocation in another tab while preparing an upload takes effect before sending audio bytes", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote, off);
  const { script } = await create(a), take = Sample.take(script, new Date());
  await a.takes.save(take.detail, take.report, Sample.audioFile("private voice"));
  await a.sync.syncNow();
  await AppSettings.setUploadRecordings(a.container, true);
  const factory = a.container.factory;
  if (!factory) throw new Error("missing test database factory");
  const otherTab = await CoachStore.open(factory, a.container.db.name);
  const originalRead = a.audio.read.bind(a.audio);
  const read = vi.spyOn(a.audio, "read").mockImplementationOnce(async name => {
    const recording = await originalRead(name);
    await AppSettings.setUploadRecordings(otherTab, false);
    return recording;
  });
  try {
    expect((await a.sync.syncNow()).errors).toBe(0);
    expect(read).toHaveBeenCalled();
    expect(audioFiles(remote)).toEqual([]);
  } finally {
    read.mockRestore();
    otherTab.close();
  }
  await AppSettings.setUploadRecordings(a.container, true);
  expect((await a.sync.syncNow()).pushed).toBe(1);
  expect(audioFiles(remote)).toHaveLength(1);
});

test("consent persists through closing and reopening the database, but never follows synced settings", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote, off), b = await Device.make(remote, off);
  const { script } = await create(a), take = Sample.take(script, new Date());
  await a.takes.save(take.detail, take.report, Sample.audioFile("local backlog"));
  await a.sync.syncNow();
  const factory = a.container.factory;
  if (!factory) throw new Error("missing test database factory");
  const name = a.container.db.name;
  await AppSettings.setUploadRecordings(a.container, true);
  a.container.close();
  const reopened = await CoachStore.open(factory, name);
  try {
    expect(await AppSettings.uploadRecordings(reopened)).toBe(true);
    const sync = new SyncEngine({ container: reopened, remote, audioStore: new AudioStore(reopened), accountID: "student@example.com" });
    expect(await sync.syncNow()).toMatchObject({ pushed: 1, errors: 0 });
    await b.sync.syncNow();
    expect(await AppSettings.uploadRecordings(b.container)).toBe(false);
    await AppSettings.setUploadRecordings(reopened, false);
  } finally { reopened.close(); }
  const again = await CoachStore.open(factory, name);
  try { expect(await AppSettings.uploadRecordings(again)).toBe(false); }
  finally { again.close(); }
});

test("a real remote setting record cannot opt a device into uploading", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote, off);
  const { script } = await create(a), take = Sample.take(script, new Date());
  await a.takes.save(take.detail, take.report, Sample.audioFile("private"));
  const key = "recordings.uploadRecordings", id = SettingRecord.id(key);
  const updatedAt = new Date().toISOString();
  await remote.upload(`setting-${id.toLowerCase()}.json`, encodeJSONBytes({
    kind: "setting", id, updatedAt, payload: { key, valueData: encodeData(encodeJSONBytes(true)) },
  }), "application/json", { kind: "setting", id: id.toLowerCase(), updatedAt, deleted: "0" }, undefined);
  await a.sync.syncNow();
  expect(await AppSettings.uploadRecordings(a.container)).toBe(false);
  expect(audioFiles(remote)).toEqual([]);
  expect(remote.allFiles.some(file => file.properties.kind === "take")).toBe(true);
});

test("a failed audio upload stays pending; revocation prevents its retry", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote, off);
  const { script } = await create(a), take = Sample.take(script, new Date());
  await a.takes.save(take.detail, take.report, Sample.audioFile("retry"));
  await a.sync.syncNow();
  await AppSettings.setUploadRecordings(a.container, true);
  remote.beforeNext("upload", async () => { throw new RemoteStoreError({ kind: "network", message: "offline" }); });
  expect(await a.sync.syncNow()).toMatchObject({ pushed: 0, errors: 1 });
  await AppSettings.setUploadRecordings(a.container, false);
  expect(await a.sync.syncNow()).toMatchObject({ pushed: 0, errors: 0 });
  expect(audioFiles(remote)).toEqual([]);
  await AppSettings.setUploadRecordings(a.container, true);
  expect(await a.sync.syncNow()).toMatchObject({ pushed: 1, errors: 0 });
  expect(audioFiles(remote)).toHaveLength(1);
});

test("revocation during an admitted request stops subsequent recordings and queued syncs", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote, off);
  const { script } = await create(a);
  for (const label of ["one", "two", "three"]) {
    const take = Sample.take(script, new Date());
    await a.takes.save(take.detail, take.report, Sample.audioFile(label));
  }
  await a.sync.syncNow();
  await AppSettings.setUploadRecordings(a.container, true);
  remote.beforeNext("upload", async () => { await AppSettings.setUploadRecordings(a.container, false); });
  const second = new SyncEngine({ container: a.container, remote, audioStore: a.audio, accountID: "student@example.com" });
  const reports = await Promise.all([a.sync.syncNow(), second.syncNow()]);
  expect(reports.map(report => report.errors)).toEqual([0, 0]);
  expect(reports.reduce((sum, report) => sum + report.pushed, 0)).toBe(1);
  expect(audioFiles(remote)).toHaveLength(1);
  await AppSettings.setUploadRecordings(a.container, true);
  expect(await a.sync.syncNow()).toMatchObject({ pushed: 2, errors: 0 });
});

test("existing audio is reconciled without replacing bytes, and cached downloads cannot reupload with consent off", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote, off), b = await Device.make(remote, off);
  const { script } = await create(a), take = Sample.take(script, new Date());
  await a.takes.save(take.detail, take.report, Sample.audioFile("local"));
  await a.sync.syncNow();
  await AppSettings.setUploadRecordings(a.container, true);
  const name = `audio-${take.detail.id.toLowerCase()}.m4a`;
  // Another client creates the same recording after our pull but before the push listing.
  const original = new TextEncoder().encode("already on Drive");
  remote.beforeNext("list", async () => {
    await remote.upload(name, original, "audio/mp4", { kind: "audio", id: take.detail.id.toLowerCase() }, undefined);
  });
  expect(await a.sync.syncNow()).toMatchObject({ pushed: 0, errors: 0 });
  expect(audioFiles(remote)).toHaveLength(1);
  expect(remote.content(name)).toEqual(original);
  await b.sync.syncNow();
  expect(await blobText(await b.sync.ensureAudio(take.detail.id))).toBe("already on Drive");
  const file = audioFiles(remote)[0];
  if (!file) throw new Error("missing remote recording");
  await AppSettings.setUploadRecordings(a.container, false);
  await remote.delete(file);
  await b.sync.syncNow();
  await a.sync.syncNow();
  expect(audioFiles(remote)).toEqual([]);
  expect(await blobText(await b.sync.ensureAudio(take.detail.id))).toBe("already on Drive");
  expect(await AppSettings.uploadRecordings(b.container)).toBe(false);
});

test("a switched account cannot admit an old engine's pending audio", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote, off);
  const { script } = await create(a), take = Sample.take(script, new Date());
  await a.takes.save(take.detail, take.report, Sample.audioFile("private"));
  await a.sync.syncNow();
  await AppSettings.setUploadRecordings(a.container, true);
  remote.beforeNext("list", async () => { await new SyncDatabase(a.container).bindAccount("other@example.com"); });
  await expect(a.sync.syncNow()).rejects.toMatchObject({ reason: { kind: "notSignedIn" } });
  expect(audioFiles(remote)).toEqual([]);
});
