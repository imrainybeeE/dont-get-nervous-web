import { expect, test } from "vitest";
import { Device, Sample } from "./TestSupport.ts";
import { RemoteStoreError } from "../../src/Storage/Types.ts";
import { InMemoryRemoteStore } from "../../src/Storage/InMemoryRemoteStore.ts";
import { SyncEngine } from "../../src/Storage/SyncEngine.ts";
import { SyncDatabase, SyncFormatError } from "../../src/Storage/SyncDatabase.ts";
import { SyncTime } from "../../src/Storage/Values.ts";
import { asObject, decodeJSONBytes, encodeJSONBytes, decodeData, encodeData } from "../../src/Support/JSONCoding.ts";

const make = async (d: Device) => (await d.scripts.create({ title: "Synthetic", body: "Hello world." })).script;
const newer = "2090-01-01T00:00:00.000Z";

test("permanent failure advances cursor and changed file returns", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const script = await make(a);
  await a.sync.syncNow();
  const file = remote.allFiles[0]!, good = remote.content(file.name)!;
  const bad = await remote.upload(file.name, new TextEncoder().encode("invalid"), "application/json", file.properties, file);
  // A permanently invalid, unrelated script must not prevent recording retention from running.
  await b.settings.update(s => { s.recordings.clearDeletedAfterDays = 0; });
  const local = await make(b), take = Sample.take(local, new Date());
  await b.takes.save(take.detail, take.report, Sample.audioFile());
  await b.takes.delete(take.detail.id);
  expect((await b.sync.syncNow()).errors).toBe(1);
  expect((await b.takes.deletedTakes(local.id))[0]?.hasAudio).toBe(false);
  expect(await new SyncDatabase(b.container).value(SyncEngine.changesTokenKey)).toBeDefined();
  expect((await b.sync.syncNow()).errors).toBe(1);
  await remote.upload(bad.name, good, "application/json", bad.properties, bad);
  expect((await b.sync.syncNow()).pulled).toBe(1);
  expect(await b.scripts.script(script.id)).toBeDefined();
});

test("orphaned audio is removed", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const script = await make(a), { detail, report } = Sample.take(script, new Date());
  await a.takes.save(detail, report, undefined);
  await a.sync.syncNow();
  const name = "audio-" + detail.id.toLowerCase() + ".m4a";
  for (let i = 0; i < 2; i++) await remote.upload(name, new TextEncoder().encode("orphan"), "audio/mp4", {kind:"audio", id:detail.id.toLowerCase()}, undefined);
  expect((await b.sync.syncNow()).errors).toBe(0);
  expect(remote.allFiles.some(f => f.name === name)).toBe(false);
});

test("malformed sync time returns undefined", () => {
  for (const text of ["2026-12-11T00:00:00.Z", "Z", ".Z", "2026-12-11T00:00:00.1.2Z",
    "2026-12-32T00:00:00Z", "999999999999999999999999999999-01-01T00:00:00Z",
    "2026-12-11T00:00:00.123\nZ", "275760-09-13T00:00:00.001Z", "275761-01-01T00:00:00Z"]) {
    expect(SyncTime.parse(text)).toBeUndefined();
  }
  expect(SyncTime.parse("2026-12-11T00:00:00.123456Z")).toEqual(SyncTime.parse("2026-12-11T00:00:00.123Z"));
  expect(SyncTime.text(SyncTime.parse("10000-01-01T00:00:00.000Z")!)).toBe("10000-01-01T00:00:00.000Z");
});

test("invalid nested take preserves readable record", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const script = await make(a), { detail, report } = Sample.take(script, new Date());
  await a.takes.save(detail, report, undefined);
  await a.sync.syncNow();
  await b.sync.syncNow();
  const file = remote.allFiles.find(f => f.properties.kind === "take")!;
  const original = remote.content(file.name)!;
  for (const field of ["modeData", "detailData", "reportData"]) {
    const envelope = asObject(decodeJSONBytes(original));
    asObject(envelope.payload)[field] = "e30=";
    envelope.updatedAt = newer;
    await remote.upload(file.name, encodeJSONBytes(envelope), "application/json", {...file.properties, updatedAt:newer}, file);
    expect((await b.sync.syncNow()).errors).toBe(1);
    expect(await b.takes.detail(detail.id)).toBeDefined();
    expect((await b.sync.syncNow()).errors).toBe(1);
  }
});

test("duplicates converge on smallest ID", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const script = await make(a);
  await a.sync.syncNow();
  await b.sync.syncNow();
  const first = remote.allFiles[0]!, envelope = asObject(decodeJSONBytes(remote.content(first.name)!));
  envelope.updatedAt = newer;
  asObject(envelope.payload).body = "Newer duplicate";
  const second = await remote.upload(first.name, encodeJSONBytes(envelope), "application/json", {...first.properties, updatedAt:newer}, undefined);
  await a.sync.syncNow();
  await b.sync.syncNow();
  const canonical = [first.id, second.id].sort()[0]!;
  expect((await a.scriptRecord(script.id)).remoteFileID).toBe(canonical);
  expect((await b.scriptRecord(script.id)).remoteFileID).toBe(canonical);
  expect((await a.scripts.script(script.id))?.script.body).toBe("Newer duplicate");
  expect(asObject(asObject(decodeJSONBytes(await remote.download((await remote.metadata(canonical))!))).payload).body).toBe("Newer duplicate");
  expect(remote.allFiles).toHaveLength(2);
  const fresh = await Device.make(remote);
  await fresh.sync.syncNow();
  expect((await fresh.scriptRecord(script.id)).remoteFileID).toBe(canonical);
  await b.scripts.update(script.id, {body:"After reconciliation"});
  await b.sync.syncNow();
  expect(asObject(asObject(decodeJSONBytes(await remote.download((await remote.metadata(canonical))!))).payload).body).toBe("After reconciliation");
  const duplicateID = first.id === canonical ? second.id : first.id;
  expect(asObject(asObject(decodeJSONBytes(await remote.download((await remote.metadata(duplicateID))!))).payload).body).not.toBe("After reconciliation");
  expect(remote.allFiles).toHaveLength(2);
});

test("arrived scripts use precise creation dates", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const scripts = [await make(a), await make(a)].sort((x,y) => x.id < y.id ? -1 : 1);
  await a.sync.syncNow();
  for (const file of remote.allFiles) {
    const envelope = asObject(decodeJSONBytes(remote.content(file.name)!));
    asObject(envelope.payload).createdAt = envelope.id === scripts[0]!.id ? 818600000.123456 : 818600000.123123;
    await remote.upload(file.name, encodeJSONBytes(envelope), "application/json", file.properties, file);
  }
  await b.sync.syncNow();
  expect((await b.scripts.all()).map(s => s.script.id)).toEqual([scripts[1]!.id, scripts[0]!.id]);
});

test("unreadable canonical blocks until removed", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const script = await make(a);
  await a.sync.syncNow();
  const first = remote.allFiles[0]!, good = remote.content(first.name)!;
  const sibling = await remote.upload(first.name, good, "application/json", first.properties, undefined);
  await remote.upload(first.name, new TextEncoder().encode("invalid"), "application/json", first.properties, first);
  expect((await b.sync.syncNow()).errors).toBe(1);
  expect((await b.scriptRecord(script.id)).remoteFileID).toBe(sibling.id);
  await b.scripts.update(script.id, {body:"Pending"});
  const restarted = new SyncEngine({container:b.container, remote, audioStore:b.audio, accountID:"student@example.com"});
  expect((await restarted.syncNow()).errors).toBe(1);
  expect((await b.scriptRecord(script.id)).needsUpload).toBe(true);
  await remote.delete(first);
  expect((await restarted.syncNow()).pushed).toBe(1);
  expect(asObject(asObject(decodeJSONBytes(await remote.download(sibling))).payload).body).toBe("Pending");
});

test("unreadable restoration protects recording across empty pulls", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote);
  const script = await make(a), {detail, report} = Sample.take(script, new Date());
  await a.takes.save(detail, report, Sample.audioFile());
  await a.settings.update(s => {s.recordings.clearDeletedAfterDays = 0;});
  await a.sync.syncNow();
  await a.scripts.delete(script.id);
  await a.sync.syncNow();
  const file = remote.allFiles.find(f => f.properties.kind === "script")!;
  const envelope = asObject(decodeJSONBytes(await remote.download(file)));
  delete envelope.deletedAt; envelope.updatedAt = newer; asObject(envelope.payload).title = 12;
  await remote.upload(file.name, encodeJSONBytes(envelope), "application/json", {...file.properties, updatedAt:newer, deleted:"0"}, file);
  for (let i=0;i<3;i++) {
    expect((await a.sync.syncNow()).errors).toBe(1);
    expect(await a.takes.localAudio(detail.id)).toBeDefined();
    expect(remote.allFiles.some(f=>f.properties.kind==="audio")).toBe(true);
  }
});

test("audio before take is resolved", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const script = await make(a), {detail, report} = Sample.take(script, new Date());
  await a.takes.save(detail, report, Sample.audioFile());
  await a.sync.syncNow();
  const take = remote.allFiles.find(f=>f.properties.kind==="take")!, audio = remote.allFiles.find(f=>f.properties.kind==="audio")!;
  const data = await remote.download(take);
  await remote.delete(take);
  expect((await b.sync.syncNow()).errors).toBe(1);
  await remote.upload(take.name,data,"application/json",take.properties,undefined);
  expect((await b.sync.syncNow()).errors).toBe(0);
  expect((await new SyncDatabase(b.container).audioReference(detail.id))?.remoteFileID).toBe(audio.id);
});

test("nested take identity mismatch is rejected", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const script = await make(a), {detail, report} = Sample.take(script, new Date());
  await a.takes.save(detail, report, undefined); await a.sync.syncNow();
  const file = remote.allFiles.find(f=>f.properties.kind==="take")!;
  const envelope = asObject(decodeJSONBytes(await remote.download(file))), payload = asObject(envelope.payload);
  const nested = asObject(decodeJSONBytes(decodeData(payload.detailData)));
  nested.id = script.id; nested.scriptID = detail.id;
  payload.detailData = encodeData(encodeJSONBytes(nested));
  await remote.upload(file.name,encodeJSONBytes(envelope),"application/json",file.properties,file);
  expect((await b.sync.syncNow()).errors).toBe(1);
  expect((await b.takes.takes(script.id))).toHaveLength(0);
});

test("unchanged quarantined file recovers after restart", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const script = await make(a); await a.sync.syncNow();
  // Simulate an old decoder that cannot read a file which the next build can.
  remote.beforeNext("download", async () => { throw new SyncFormatError(); });
  expect((await b.sync.syncNow()).errors).toBe(1);
  const db = new SyncDatabase(b.container), token = await db.value(SyncEngine.changesTokenKey);
  expect(token).toBeDefined();
  const restarted = new SyncEngine({container:b.container, remote, audioStore:b.audio, accountID:"student@example.com"});
  expect((await restarted.syncNow()).pulled).toBe(1);
  expect(await db.value(SyncEngine.changesTokenKey)).toBe(token);
  expect(await b.scripts.script(script.id)).toBeDefined();
});

test("unreadable duplicate discovered during push blocks write", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote);
  const script = await make(a); await a.sync.syncNow(); await a.sync.syncNow();
  const first = remote.allFiles[0]!;
  await a.scripts.update(script.id, {body:"Pending"});
  remote.beforeNext("list", async () => {
    await remote.upload(first.name, new TextEncoder().encode("invalid"), "application/json", first.properties, undefined);
  });
  expect((await a.sync.syncNow()).errors).toBe(1);
  expect((await a.scriptRecord(script.id)).needsUpload).toBe(true);
  expect(asObject(asObject(decodeJSONBytes(await remote.download(first))).payload).body).toBe("Hello world.");
});

test("invalid audio canonical does not hide valid sibling", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const script = await make(a), {detail,report} = Sample.take(script, new Date());
  await a.takes.save(detail,report,Sample.audioFile()); await a.sync.syncNow(); await b.sync.syncNow();
  const first = remote.allFiles.find(f=>f.properties.kind==="audio")!, data = await remote.download(first);
  const sibling = await remote.upload(first.name,data,"audio/mp4",first.properties,undefined);
  await remote.upload(first.name,data,"audio/mp4",{...first.properties,kind:"script"},first);
  expect((await b.sync.syncNow()).errors).toBe(1);
  expect((await new SyncDatabase(b.container).audioReference(detail.id))?.remoteFileID).toBe(sibling.id);
});

test("unreadable take restoration protects recording", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote);
  const script = await make(a), {detail, report} = Sample.take(script, new Date());
  await a.takes.save(detail, report, Sample.audioFile());
  await a.sync.syncNow();
  await a.takes.delete(detail.id);
  await a.sync.syncNow();
  await a.settings.update(s => {s.recordings.clearDeletedAfterDays = 0;});
  const file = remote.allFiles.find(f => f.properties.kind === "take")!;
  const envelope = asObject(decodeJSONBytes(await remote.download(file)));
  delete envelope.deletedAt;
  envelope.updatedAt = newer;
  const properties = {...file.properties, updatedAt: newer, deleted: "0"};
  const good = encodeJSONBytes(envelope);
  asObject(envelope.payload).detailData = encodeData(new TextEncoder().encode("invalid restoration"));
  await remote.upload(file.name, encodeJSONBytes(envelope), "application/json", properties, file);
  for (let i = 0; i < 3; i++) {
    expect((await a.sync.syncNow()).errors).toBe(1);
    expect(await a.takes.localAudio(detail.id)).toBeDefined();
    expect(remote.allFiles.some(f => f.properties.kind === "audio")).toBe(true);
  }
  await remote.upload(file.name, good, "application/json", properties, file);
  expect((await a.sync.syncNow()).errors).toBe(0);
  expect((await a.takes.takes(script.id))[0]?.hasAudio).toBe(true);
});

test("newest sibling discovered during push wins", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote);
  const script = await make(a);
  await a.sync.syncNow(); await a.sync.syncNow();
  const first = remote.allFiles[0]!;
  await a.scripts.update(script.id, {body: "Local edit"});
  const envelope = asObject(decodeJSONBytes(await remote.download(first)));
  envelope.updatedAt = newer;
  asObject(envelope.payload).body = "Newer sibling";
  remote.beforeNext("list", async () => {
    await remote.upload(first.name, encodeJSONBytes(envelope), "application/json", {...first.properties, updatedAt: newer}, undefined);
  });
  expect((await a.sync.syncNow()).conflicts).toBe(1);
  expect((await a.scripts.script(script.id))?.script.body).toBe("Newer sibling");
  await a.sync.syncNow();
  expect(asObject(asObject(decodeJSONBytes(await remote.download(first))).payload).body).toBe("Newer sibling");
});

test("purge all audio formats and retry partial deletion", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const script = await make(a), {detail, report} = Sample.take(script, new Date());
  await a.takes.save(detail, report, undefined);
  await a.sync.syncNow();
  const prefix = "audio-" + detail.id.toLowerCase();
  for (const ext of ["m4a", "m4a", "wav"]) {
    await remote.upload(prefix + "." + ext, new TextEncoder().encode("orphan"), "application/octet-stream",
      {kind:"audio", id:detail.id.toLowerCase()}, undefined);
  }
  remote.beforeNext("delete", async () => { throw new RemoteStoreError({kind:"network", message:"interrupted"}); });
  expect((await b.sync.syncNow()).errors).toBe(1);
  expect(remote.allFiles.filter(f => f.properties.kind === "audio")).toHaveLength(3);
  expect((await b.sync.syncNow()).errors).toBe(0);
  expect(remote.allFiles.some(f => f.properties.kind === "audio")).toBe(false);
});

test("inconsistent take metadata is rejected", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const script = await make(a), {detail, report} = Sample.take(script, new Date());
  await a.takes.save(detail, report, undefined);
  await a.sync.syncNow();
  const file = remote.allFiles.find(f => f.properties.kind === "take")!;
  const original = await remote.download(file);
  for (let field = 0; field < 6; field++) {
    const envelope = asObject(decodeJSONBytes(original)), payload = asObject(envelope.payload);
    envelope.updatedAt = newer;
    switch (field) {
      case 0: payload.modeData = encodeData(encodeJSONBytes({timed:{target:10}})); break;
      case 1: payload.duration = Number(payload.duration) + 1; break;
      case 2: payload.accuracy = 0.5; break;
      case 3: payload.startedAt = Number(payload.startedAt) + 100; break;
      case 4: payload.revisionRaw = "wrong"; break;
      default: {
        const nested = asObject(decodeJSONBytes(decodeData(payload.detailData)));
        nested.tokenTexts = ["wrong length"];
        payload.detailData = encodeData(encodeJSONBytes(nested));
      }
    }
    await remote.upload(file.name, encodeJSONBytes(envelope), "application/json", {...file.properties, updatedAt: newer}, file);
    expect((await b.sync.syncNow()).errors).toBe(1);
    expect(await b.takes.takes(script.id)).toHaveLength(0);
  }
});
