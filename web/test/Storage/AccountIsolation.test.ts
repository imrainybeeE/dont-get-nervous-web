import { expect, test } from "vitest";
import { ChatMessage, JudgeExchange, JudgeQuestion } from "../../src/CoachAgent/index.ts";
import { AppSettings, AudioStore, CoachStore, InMemoryRemoteStore, JudgeSession, SyncEngine } from "../../src/Storage/index.ts";
import { SyncDatabase } from "../../src/Storage/SyncDatabase.ts";
import { Device, Sample, blobText, text } from "./TestSupport.ts";

function engine(device: Device, remote: InMemoryRemoteStore, email: string, subject?: string) {
  return new SyncEngine({container: device.container, audioStore: device.audio, remote, accountID: email, accountSubject: subject});
}

test("a second account cannot pull, upload or play remote audio; keep-local survives reopening", async () => {
  const device = await Device.make();
  const factory = device.container.factory!;
  const a = new InMemoryRemoteStore(), b = new InMemoryRemoteStore();
  const syncA = engine(device, a, "a@example.com", "subject-a");
  const syncB = engine(device, b, "b@example.com", "subject-b");
  expect(await syncA.prepareAccount()).toMatchObject({kind: "ready"});
  const {script} = await device.scripts.create({title: "Student A", body: Sample.body});
  const {detail, report} = Sample.take(script, new Date());
  await device.takes.save(detail, report, Sample.audioFile("private voice"));
  const thread = await device.chat.createThread(script.id, "Private conversation");
  const message = ChatMessage.make({role: "user", parts: [{kind: "text", text: "Private rehearsal thoughts"}]});
  await device.chat.append(message, thread.id);
  await device.judge.save(JudgeSession.make({scriptID: script.id, difficulty: "standard",
    exchanges: [JudgeExchange.make({question: JudgeQuestion.make("Private question?")})]}));
  await syncA.syncNow();
  expect(a.allFiles.map(f => f.properties.kind)).toEqual(expect.arrayContaining(["script", "take", "audio", "message", "judge", "thread"]));
  const original = await device.scriptRecord(script.id);
  await expect(syncB.syncNow()).rejects.toMatchObject({reason: {kind: "notSignedIn"}});
  expect(await device.scriptRecord(script.id)).toEqual(original);
  const pending = await syncB.prepareAccount();
  if (pending.kind !== "accountMismatch") throw new Error("Missing account mismatch");
  expect(pending).toMatchObject({previousAccount: "a@example.com", nextAccount: "b@example.com", localOnly: false});
  await syncB.keepLocal(pending.confirmation);
  await expect(syncB.syncNow()).rejects.toMatchObject({reason: {kind: "notSignedIn"}});
  await expect(syncA.syncNow()).rejects.toMatchObject({reason: {kind: "notSignedIn"}});
  expect(await blobText(await syncB.ensureAudio(detail.id))).toBe("private voice");
  // Missing local audio must not be downloaded from the wrong account.
  await device.audio.remove((await device.takes.detail(detail.id))!.audioFileName!);
  await expect(syncB.ensureAudio(detail.id)).rejects.toMatchObject({reason: {kind: "notSignedIn"}});
  expect(b.operations).toEqual([]);
  expect(await device.chat.messages(thread.id)).toEqual([message]);
  device.container.close();
  const reopened = await CoachStore.open(factory);
  try {
    const next = new SyncEngine({container: reopened, audioStore: new AudioStore(reopened), remote: b,
      accountID: "b@example.com", accountSubject: "subject-b"});
    expect(await next.prepareAccount()).toMatchObject({kind: "accountMismatch", localOnly: true, confirmation: pending.confirmation});
    await expect(next.syncNow()).rejects.toMatchObject({reason: {kind: "notSignedIn"}});
    expect(b.operations).toEqual([]);
    expect(await reopened.withContext(["script"], "readonly", ctx => ctx.get("script", script.id))).toBeDefined();
  } finally { reopened.close(); }
});

test("explicit move transfers the opted-in local library once and cannot be replayed", async () => {
  const device = await Device.make();
  try {
    const a = new InMemoryRemoteStore(), b = new InMemoryRemoteStore();
    const syncA = engine(device, a, "a@example.com", "subject-a");
    const syncB = engine(device, b, "b@example.com", "subject-b");
    expect(await syncA.prepareAccount()).toMatchObject({kind: "ready"});
    const {script} = await device.scripts.create({title: "Student A", body: Sample.body});
    const {detail, report} = Sample.take(script, new Date());
    await device.takes.save(detail, report, Sample.audioFile("local recording"));
    await syncA.syncNow();
    const before = a.allFiles;
    const pending = await syncB.prepareAccount();
    if (pending.kind !== "accountMismatch") throw new Error("Missing account mismatch");
    await syncB.moveAccount(pending.confirmation);
    expect(await AppSettings.uploadRecordings(device.container)).toBe(true);
    expect(await syncB.syncNow()).toMatchObject({pushed: before.length, errors: 0});
    expect(b.allFiles.map(f => f.name)).toEqual(before.map(f => f.name));
    expect(text(b.content("audio-" + detail.id.toLowerCase() + ".m4a"))).toBe("local recording");
    const uploads = b.operations.filter(op => op === "upload").length;
    await expect(syncB.moveAccount(pending.confirmation)).rejects.toMatchObject({reason: {kind: "notSignedIn"}});
    expect((await syncB.syncNow()).pushed).toBe(0);
    expect(b.operations.filter(op => op === "upload")).toHaveLength(uploads);
    expect(a.allFiles).toEqual(before);
    await expect(syncA.syncNow()).rejects.toMatchObject({reason: {kind: "notSignedIn"}});
  } finally { device.container.close(); }
});

test("stale confirmation cannot move to a different account or survive a return to the owner", async () => {
  const device = await Device.make(), remote = new InMemoryRemoteStore();
  try {
    const a = engine(device, remote, "a@example.com", "a");
    const b = engine(device, remote, "b@example.com", "b");
    const c = engine(device, remote, "c@example.com", "c");
    await a.prepareAccount();
    const first = await b.prepareAccount(), second = await c.prepareAccount();
    if (first.kind !== "accountMismatch" || second.kind !== "accountMismatch") throw new Error("Missing account mismatch");
    await expect(b.moveAccount(first.confirmation)).rejects.toMatchObject({reason: {kind: "notSignedIn"}});
    await expect(b.moveAccount(second.confirmation)).rejects.toMatchObject({reason: {kind: "notSignedIn"}});
    const resume = await a.prepareAccount();
    if (resume.kind !== "accountMismatch") throw new Error("Returning owner must confirm resumption");
    await expect(c.moveAccount(second.confirmation)).rejects.toMatchObject({reason: {kind: "notSignedIn"}});
    await a.moveAccount(resume.confirmation);
    expect(remote.operations).toEqual([]);
  } finally { device.container.close(); }
});

test("an immutable Google subject protects even a recycled email; legacy email-only binding requires confirmation", async () => {
  const device = await Device.make(), remote = new InMemoryRemoteStore();
  try {
    const legacy = engine(device, remote, "student@example.com");
    await legacy.prepareAccount();
    const verified = engine(device, remote, "student@example.com", "subject-a");
    const pending = await verified.prepareAccount();
    if (pending.kind !== "accountMismatch") throw new Error("Cannot assume legacy ownership");
    await verified.moveAccount(pending.confirmation);
    const renamed = engine(device, remote, "renamed@example.com", "subject-a");
    expect(await renamed.prepareAccount()).toMatchObject({kind: "ready"});
    const recycled = engine(device, remote, "renamed@example.com", "subject-b");
    expect(await recycled.prepareAccount()).toMatchObject({kind: "accountMismatch"});
    // Resetting file identifiers is not a way to reset account ownership.
    await new SyncDatabase(device.container).resetRemoteState();
    await expect(recycled.syncNow()).rejects.toMatchObject({reason: {kind: "notSignedIn"}});
    expect(remote.operations).toEqual([]);
  } finally { device.container.close(); }
});

test("old settings decode without an account or consent field", () => {
  const old = AppSettings.decode({recordings: {keepAudio: false, clearDeletedAfterDays: null}});
  expect(old.recordings).toEqual({keepAudio: false, clearDeletedAfterDays: undefined});
  expect(AppSettings.decode(AppSettings.encode(old))).toEqual(old);
});

test("unowned legacy work remains blocked across keep-local, reopen and a different verified login", async () => {
  const device = await Device.make(), remote = new InMemoryRemoteStore();
  const {script} = await device.scripts.create({title: "Unowned legacy speech", body: Sample.body});
  const factory = device.container.factory!;
  const b = engine(device, remote, "b@example.com", "b");
  const pending = await b.prepareAccount();
  if (pending.kind !== "accountMismatch") throw new Error("Unowned work was implicitly claimed");
  expect(pending.previousAccount).toBeUndefined();
  await b.keepLocal(pending.confirmation);
  await expect(b.syncNow()).rejects.toMatchObject({reason: {kind: "notSignedIn"}});
  device.container.close();
  const reopened = await CoachStore.open(factory);
  try {
    const next = new SyncEngine({container: reopened, audioStore: new AudioStore(reopened), remote,
      accountID: "b@example.com", accountSubject: "b"});
    expect(await next.prepareAccount()).toMatchObject({kind: "accountMismatch", localOnly: true});
    const c = new SyncEngine({container: reopened, audioStore: new AudioStore(reopened), remote,
      accountID: "c@example.com", accountSubject: "c"});
    const choice = await c.prepareAccount();
    expect(choice).toMatchObject({kind: "accountMismatch", previousAccount: undefined, localOnly: false});
    await expect(next.moveAccount(pending.confirmation)).rejects.toMatchObject({reason: {kind: "notSignedIn"}});
    await expect(c.syncNow()).rejects.toMatchObject({reason: {kind: "notSignedIn"}});
    expect(remote.operations).toEqual([]);
    expect(await reopened.withContext(["script"], "readonly", ctx => ctx.get("script", script.id))).toBeDefined();
  } finally { reopened.close(); }
});

test("a confirmed transfer survives a failed first push and reopening, but does not authorize a third account", async () => {
  const device = await Device.make(), a = new InMemoryRemoteStore(), b = new InMemoryRemoteStore(), c = new InMemoryRemoteStore();
  const syncA = engine(device, a, "a@example.com", "a"), syncB = engine(device, b, "b@example.com", "b");
  await syncA.prepareAccount();
  const {script} = await device.scripts.create({title: "Transferred work", body: Sample.body});
  await syncA.syncNow();
  const pending = await syncB.prepareAccount();
  if (pending.kind !== "accountMismatch") throw new Error("Missing switch");
  await syncB.moveAccount(pending.confirmation);
  b.beforeNext("upload", async () => { throw new Error("Interrupted upload"); });
  expect((await syncB.syncNow()).errors).toBeGreaterThan(0);
  expect(b.allFiles).toEqual([]);
  const factory = device.container.factory!;
  device.container.close();
  const reopened = await CoachStore.open(factory);
  try {
    const freshB = new SyncEngine({container: reopened, audioStore: new AudioStore(reopened), remote: b,
      accountID: "b@example.com", accountSubject: "b"});
    expect((await freshB.syncNow()).pushed).toBe(1);
    expect(b.allFiles.map(file => file.properties.id)).toEqual([script.id.toLowerCase()]);
    expect((await freshB.syncNow()).pushed).toBe(0);
    const freshC = new SyncEngine({container: reopened, audioStore: new AudioStore(reopened), remote: c,
      accountID: "c@example.com", accountSubject: "c"});
    await expect(freshC.syncNow()).rejects.toMatchObject({reason: {kind: "notSignedIn"}});
    await expect(freshC.moveAccount(pending.confirmation)).rejects.toMatchObject({reason: {kind: "notSignedIn"}});
    expect(c.operations).toEqual([]);
  } finally { reopened.close(); }
});

test("local work created during a suspended account switch cannot silently upload to the returning owner", async () => {
  const device = await Device.make(), a = new InMemoryRemoteStore(), b = new InMemoryRemoteStore();
  try {
    const original = engine(device, a, "a@example.com", "a"), different = engine(device, b, "b@example.com", "b");
    await original.prepareAccount();
    const {script: old} = await device.scripts.create({title: "A's speech", body: Sample.body});
    await original.syncNow();
    const prior = await device.scriptRecord(old.id);
    const pending = await different.prepareAccount();
    if (pending.kind !== "accountMismatch") throw new Error("Missing switch");
    await different.keepLocal(pending.confirmation);
    const {script: local} = await device.scripts.create({title: "Work made while suspended", body: "Private local work"});
    const resume = await original.prepareAccount();
    if (resume.kind !== "accountMismatch") throw new Error("Implicit resume");
    await expect(original.syncNow()).rejects.toMatchObject({reason: {kind: "notSignedIn"}});
    expect(a.allFiles.map(file => file.properties.id)).toEqual([old.id.toLowerCase()]);
    expect(b.operations).toEqual([]);
    await original.moveAccount(resume.confirmation);
    expect(await device.scriptRecord(old.id)).toEqual(prior);
    expect((await original.syncNow()).pushed).toBe(1);
    expect(a.allFiles.map(file => file.properties.id).sort()).toEqual([old.id, local.id].map(id => id.toLowerCase()).sort());
  } finally { device.container.close(); }
});
