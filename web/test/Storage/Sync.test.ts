import { expect, test } from "vitest";
import { ChatMessage, ScriptEditProposal } from "../../src/CoachAgent/index.ts";
import { FadeSettings } from "../../src/Memorise/index.ts";
import { InMemoryRemoteStore, RemoteStoreError, SyncReport } from "../../src/Storage/index.ts";
import { SyncTime } from "../../src/Storage/Values.ts";
import { newUUID } from "../../src/Support/UUID.ts";
import { Device, Sample, blobText, sleep, text } from "./TestSupport.ts";

const report = SyncReport.make;
const create = (d: Device) => d.scripts.create({ title: "Refill", body: Sample.body, language: "en" });

test("script created on one device appears on another", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const { script } = await create(a);
  const fade = FadeSettings.make({ style: "wholeLines" });
  await a.scripts.setFadeSettings(fade, script.id);
  expect(await a.sync.syncNow()).toEqual(report({ pushed: 2 }));
  const file = remote.allFiles.find((f) => f.name.startsWith("script-"));
  expect(file).toBeDefined();
  if (!file) throw Error("missing script file");
  const { updatedAt } = await a.scriptRecord(script.id);
  expect(file.name).toBe(`script-${script.id.toLowerCase()}.json`);
  expect(file.properties).toEqual({ kind: "script", id: script.id.toLowerCase(), updatedAt: SyncTime.text(updatedAt), deleted: "0" });
  expect((await a.scriptRecord(script.id)).needsUpload).toBe(false);
  expect((await a.scriptRecord(script.id)).remoteFileID).toBe(file.id);
  expect(await b.sync.syncNow()).toEqual(report({ pulled: 2 }));
  expect(await b.scripts.script(script.id)).toEqual(await a.scripts.script(script.id));
  expect(await b.scripts.fadeSettings(script.id)).toEqual(fade);
  expect((await b.scriptRecord(script.id)).needsUpload).toBe(false);
});

test("edit on one device reaches the other", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const { script } = await create(a);
  await a.sync.syncNow(); await b.sync.syncNow();
  await b.scripts.update(script.id, { title: "Refill, don't landfill", body: Sample.body + " Thank you." });
  expect(await b.sync.syncNow()).toEqual(report({ pushed: 1 }));
  expect(await a.sync.syncNow()).toEqual(report({ pulled: 1 }));
  const onA = await a.scripts.script(script.id);
  expect(onA?.script.title).toBe("Refill, don't landfill");
  expect(onA?.script.body).toBe(Sample.body + " Thank you.");
  expect(onA).toEqual(await b.scripts.script(script.id));
  expect(remote.allFiles).toHaveLength(1);
});

test("delete and restore propagate", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const { script } = await create(a);
  await a.sync.syncNow(); await b.sync.syncNow();
  await b.scripts.delete(script.id);
  await b.sync.syncNow();
  expect(remote.allFiles[0]?.properties.deleted).toBe("1");
  expect(await a.sync.syncNow()).toEqual(report({ pulled: 1 }));
  expect(await a.scripts.all()).toEqual([]);
  expect((await a.scripts.deleted()).map((s) => s.script.id)).toEqual([script.id]);
  await a.scripts.restore(script.id); await a.sync.syncNow();
  expect(remote.allFiles[0]?.properties.deleted).toBe("0");
  expect(await b.sync.syncNow()).toEqual(report({ pulled: 1 }));
  expect((await b.scripts.all()).map((s) => s.script.id)).toEqual([script.id]);
});

test("newer tombstone wins over an older edit being pushed", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const { script } = await create(a);
  await a.sync.syncNow(); await b.sync.syncNow();
  await a.scripts.update(script.id, { title: "Older edit" });
  await sleep(5);
  await b.scripts.delete(script.id);
  const tombstoneTime = (await b.scriptRecord(script.id)).updatedAt;
  remote.beforeNext("metadata", async () => { await b.sync.syncNow(); });
  expect(await a.sync.syncNow()).toEqual(report({ pulled: 1, conflicts: 1 }));
  const onA = await a.scripts.script(script.id);
  expect(onA?.deletedAt).toBeDefined();
  expect(onA?.script.title).toBe("Refill");
  expect((await a.scriptRecord(script.id)).updatedAt).toEqual(tombstoneTime);
  expect((await a.scriptRecord(script.id)).needsUpload).toBe(false);
  expect(remote.allFiles.map((f) => f.properties.deleted)).toEqual(["1"]);
  expect(await a.sync.syncNow()).toEqual(report());
  const c = await Device.make(remote);
  expect(await c.sync.syncNow()).toEqual(report({ pulled: 1 }));
  expect(await c.scripts.all()).toEqual([]);
  expect((await c.scripts.deleted()).map((s) => s.script.id)).toEqual([script.id]);
  expect((await c.scripts.script(script.id))?.script.title).toBe("Refill");
});

test("exact tie keeps the local edit one millisecond later", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const { script } = await create(a);
  await a.sync.syncNow(); await b.sync.syncNow();
  await a.scripts.update(script.id, { title: "A's title" });
  await b.scripts.update(script.id, { title: "B's title" });
  const tie = SyncTime.date(Date.now() + 1000);
  await a.setScriptUpdatedAt(tie, script.id); await b.setScriptUpdatedAt(tie, script.id);
  expect(await a.sync.syncNow()).toEqual(report({ pushed: 1 }));
  expect(await b.sync.syncNow()).toEqual(report({ pushed: 1 }));
  const bumped = SyncTime.date(SyncTime.millis(tie) + 1);
  expect((await b.scriptRecord(script.id)).updatedAt).toEqual(bumped);
  expect((await b.scriptRecord(script.id)).needsUpload).toBe(false);
  expect(remote.allFiles[0]?.properties.updatedAt).toBe(SyncTime.text(bumped));
  expect(await a.sync.syncNow()).toEqual(report({ pulled: 1 }));
  expect((await a.scripts.script(script.id))?.script.title).toBe("B's title");
  expect((await a.scriptRecord(script.id)).updatedAt).toEqual(bumped);
});

test("tie with the same content is already uploaded", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote);
  const { script } = await create(a);
  await a.sync.syncNow();
  await a.setScriptNeedsUpload(true, script.id);
  expect(await a.sync.syncNow()).toEqual(report());
  expect((await a.scriptRecord(script.id)).needsUpload).toBe(false);
  expect(remote.operations.filter((op) => op === "upload")).toHaveLength(1);
});

test("chat messages and proposals sync", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const { script } = await create(a);
  const thread = await a.chat.createThread(script.id, "Opening");
  const start = new Date(1800000000000);
  const messages = [
    ChatMessage.make({ role: "user", parts: [{ kind: "context", text: "Just rehearsed." }, { kind: "text", text: "How did I do?" }], createdAt: start }),
    ChatMessage.make({ role: "assistant", parts: [{ kind: "text", text: "Well." }, { kind: "providerData", provider: "claude", json: "{}" }], provider: "claude", createdAt: new Date(start.getTime() + 3000) }),
  ];
  for (const m of messages) await a.chat.append(m, thread.id);
  const proposal = ScriptEditProposal.make({ scriptID: script.id, original: "two hundred", replacement: "200", reason: "Shorter" });
  await a.chat.save(proposal, thread.id);
  expect(await a.sync.syncNow()).toEqual(report({ pushed: 5 }));
  expect(await b.sync.syncNow()).toEqual(report({ pulled: 5 }));
  expect(await b.chat.threads(script.id)).toEqual([thread]);
  expect(await b.chat.messages(thread.id)).toEqual(messages);
  expect(await b.chat.pending(script.id)).toEqual([proposal]);
  await b.chat.setStatus("accepted", proposal.id);
  await b.chat.renameThread(thread.id, "Opening line");
  expect(await b.sync.syncNow()).toEqual(report({ pushed: 2 }));
  expect(await a.sync.syncNow()).toEqual(report({ pulled: 2 }));
  expect(await a.chat.pending(script.id)).toEqual([]);
  expect((await a.chat.threads(script.id)).map((t) => t.title)).toEqual(["Opening line"]);
});

test("audio uploads once and downloads on demand", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const { script } = await create(a);
  const take = Sample.take(script, new Date());
  await a.takes.save(take.detail, take.report, Sample.audioFile("recorded speech"));
  expect(await a.sync.syncNow()).toEqual(report({ pushed: 4 })); // script, take, mastery, audio
  const audioName = `audio-${take.detail.id.toLowerCase()}.m4a`;
  expect(text(remote.content(audioName))).toBe("recorded speech");
  expect(await a.sync.syncNow()).toEqual(report());
  expect(remote.operations.filter((op) => op === "upload")).toHaveLength(4);
  expect(await b.sync.syncNow()).toEqual(report({ pulled: 3 }));
  expect(remote.operations.filter((op) => op === "download")).toHaveLength(3);
  expect(await b.takes.localAudio(take.detail.id)).toBeUndefined();
  expect((await b.takes.takes(script.id))[0]?.hasAudio).toBe(true);
  const blob = await b.sync.ensureAudio(take.detail.id);
  expect(await blobText(blob)).toBe("recorded speech");
  // Each call returns a copy of the stored Blob, so compare bytes and MIME type.
  for (const copy of [await b.takes.localAudio(take.detail.id), await b.sync.ensureAudio(take.detail.id)]) {
    expect(await blobText(copy)).toBe(await blobText(blob));
    expect(copy?.type).toBe(blob.type);
  }
  expect(remote.operations.filter((op) => op === "download")).toHaveLength(4);
  expect(await b.sync.syncNow()).toEqual(report());
  expect(remote.operations.filter((op) => op === "upload")).toHaveLength(4);
});

test("ensure audio without a recording throws", async () => {
  const a = await Device.make(), { script } = await create(a);
  const take = Sample.take(script, new Date());
  await a.takes.save(take.detail, take.report, undefined);
  await expect(a.sync.ensureAudio(take.detail.id)).rejects.toMatchObject({ reason: { kind: "noAudio" } });
  await expect(a.sync.ensureAudio(newUUID())).rejects.toMatchObject({ reason: { kind: "notFound" } });
});

test("second sync with no changes does nothing", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const { script } = await create(a), take = Sample.take(script, new Date());
  await a.takes.save(take.detail, take.report, undefined);
  const thread = await a.chat.createThread(script.id, "Chat");
  await a.chat.append(ChatMessage.make({ role: "user", parts: [{ kind: "text", text: "Hi" }] }), thread.id);
  expect(await a.sync.syncNow()).toEqual(report({ pushed: 5 }));
  expect(await b.sync.syncNow()).toEqual(report({ pulled: 5 }));
  for (const d of [a, b, a, b]) {
    const before = remote.operations.length;
    expect(await d.sync.syncNow()).toEqual(report());
    expect(remote.operations.slice(before)).toEqual(["changes"]);
  }
});

test("signed out remote stops the sync", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote);
  const { script } = await create(a);
  remote.failAll(new RemoteStoreError({ kind: "unauthorized" }));
  await expect(a.sync.syncNow()).rejects.toMatchObject({ reason: { kind: "unauthorized" } });
  remote.failAll(new RemoteStoreError({ kind: "notSignedIn" }));
  await expect(a.sync.syncNow()).rejects.toMatchObject({ reason: { kind: "notSignedIn" } });
  remote.failAll(undefined);
  remote.beforeNext("upload", async () => { throw new RemoteStoreError({ kind: "unauthorized" }); });
  await expect(a.sync.syncNow()).rejects.toMatchObject({ reason: { kind: "unauthorized" } });
  expect((await a.scriptRecord(script.id)).needsUpload).toBe(true);
  expect(await a.sync.syncNow()).toEqual(report({ pushed: 1 }));
});

test("failed files are retried next sync", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  await a.scripts.create({ title: "One", body: "One.", language: "en" });
  await a.scripts.create({ title: "Two", body: "Two.", language: "en" });
  const offline = async () => { throw new RemoteStoreError({ kind: "network", message: "offline" }); };
  remote.beforeNext("upload", offline);
  expect(await a.sync.syncNow()).toEqual(report({ pushed: 1, errors: 1 }));
  expect(await a.sync.syncNow()).toEqual(report({ pushed: 1 }));
  remote.beforeNext("download", offline);
  expect(await b.sync.syncNow()).toEqual(report({ pulled: 1, errors: 1 }));
  expect(await b.sync.syncNow()).toEqual(report({ pulled: 1 }));
  expect(new Set((await b.scripts.all()).map((s) => s.script.title))).toEqual(new Set(["One", "Two"]));
});

test("vanished file is created again", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const { script } = await create(a);
  await a.sync.syncNow();
  const original = remote.allFiles[0];
  expect(original).toBeDefined();
  if (!original) throw Error("missing original");
  await a.scripts.update(script.id, { title: "Edited" });
  remote.beforeNext("metadata", () => remote.delete(original));
  expect(await a.sync.syncNow()).toEqual(report({ pushed: 1 }));
  const recreated = remote.allFiles[0];
  expect(recreated).toBeDefined();
  expect(recreated?.id).not.toBe(original.id);
  expect(recreated?.name).toBe(original.name);
  expect((await a.scriptRecord(script.id)).remoteFileID).toBe(recreated?.id);
  expect(await b.sync.syncNow()).toEqual(report({ pulled: 1 }));
  expect((await b.scripts.script(script.id))?.script.title).toBe("Edited");
});

test("cleared remote data is uploaded again", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote);
  const { script } = await create(a);
  await a.sync.syncNow();
  for (const file of remote.allFiles) await remote.delete(file);
  expect(await a.sync.syncNow()).toEqual(report({ pushed: 1 }));
  expect(remote.allFiles.map((f) => f.name)).toEqual([`script-${script.id.toLowerCase()}.json`]);
  expect((await a.scriptRecord(script.id)).needsUpload).toBe(false);
});
