import { IDBFactory } from "fake-indexeddb";
import { expect, test } from "vitest";
import { ChatMessage } from "../../src/CoachAgent/index.ts";
import { TakeDetail } from "../../src/RehearsalAnalysis/index.ts";
import { AI, AppSettings, Recordings, SettingsRepository } from "../../src/Storage/AppSettings.ts";
import { JudgeSession } from "../../src/Storage/JudgeRepository.ts";
import { SecretItem, DeviceSecretStore } from "../../src/Storage/SecretVault.ts";
import { CoachStore, SettingRecord } from "../../src/Storage/Schema.ts";
import { JSONCoding } from "../../src/Storage/Values.ts";
import { Device, Sample, blobText } from "./TestSupport.ts";

test("concurrent take saves keep first details and recording", async () => {
  const d = await Device.make();
  const { script } = await d.scripts.create({ title: "Synthetic", body: "Hello world." });
  const { detail, report } = Sample.take(script, new Date());
  const results = await Promise.all([
    d.takes.save({ ...detail, duration: 1 }, report, Sample.audioFile("first")),
    d.takes.save({ ...detail, duration: 2 }, report, Sample.audioFile("second")),
  ]);
  expect(results.map((x) => x.duration)).toEqual([1, 1]);
  expect((await d.takes.detail(detail.id))?.duration).toBe(1);
  expect(await blobText(await d.takes.localAudio(detail.id))).toBe("first");
});

test("unsupported recording is rejected without saving or discarding it", async () => {
  const d = await Device.make();
  const { script } = await d.scripts.create({ title: "Synthetic", body: "Hello world." });
  const { detail, report } = Sample.take(script, new Date());
  const audio = new Blob(["recording"], { type: "audio/webm;codecs=opus" });
  await expect(d.takes.save(detail, report, audio)).rejects.toThrow(/unsupported/i);
  expect(await d.takes.detail(detail.id)).toBeUndefined();
  expect(await d.audio.fileExists(detail.id.toLowerCase() + ".webm")).toBe(false);
  expect(await audio.text()).toBe("recording");
  await d.settings.update((s) => { s.recordings.keepAudio = false; });
  await expect(d.takes.save(detail, report, audio)).rejects.toThrow(/unsupported/i);
});

test("unknown synced settings group is inert", async () => {
  const d = await Device.make();
  const key = "__proto__.storageAuditCanary";
  const id = SettingRecord.id(key);
  await d.container.withContext(["setting"], "readwrite", (context) => context.put("setting", {
    id, key, valueData: JSONCoding.encode("canary"), updatedAt: new Date(), needsUpload: false,
  }));
  try {
    expect(await d.settings.settings()).toEqual(AppSettings.make());
    expect(Object.hasOwn(Object.prototype, "storageAuditCanary")).toBe(false);
  } finally {
    Reflect.deleteProperty(Object.prototype, "storageAuditCanary");
  }
});

test("deleted credential disappears from other instance", async () => {
  const d = await Device.make();
  const service = "storage-audit-noncredential";
  const item = new SecretItem(d.container, service, "claude");
  await item.write(new Uint8Array([65]));
  const a = await DeviceSecretStore.open(d.container, service);
  const b = await DeviceSecretStore.open(d.container, service);
  a.setSecret(undefined, "claude");
  await a.flush();
  expect(await item.read()).toBeUndefined();
  expect(await b.readSecret("claude")).toBeUndefined();
  expect(b.secret("claude")).toBeUndefined();
});

test.each(["openRouter", "claude", "gemini"] as const)("provider revalidates credential across database connections (%s)", async (id) => {
  const factory = new IDBFactory();
  const a = await CoachStore.open(factory);
  const b = await CoachStore.open(factory);
  const service = "storage-audit-noncredential";
  const item = new SecretItem(a, service, id);
  await item.write(new Uint8Array([65]));
  try {
    const store = await DeviceSecretStore.open(b, service);
    const ai = AI.make();
    ai.providers = [id];
    let sent = false;
    const provider = AI.makeProviders(ai, store, async () => { sent = true; throw new Error("Unexpected request"); })[0]!;
    expect(await provider.availability()).toBe("available");
    await item.delete();
    expect(await provider.availability()).toBe("missingKey");
    const stream = provider.respond("", [], [], { execute: async () => ({ content: "", isError: false }) });
    await expect(stream[Symbol.asyncIterator]().next()).rejects.toMatchObject({ reason: { kind: "missingKey" } });
    expect(sent).toBe(false);
  } finally {
    await item.delete();
    a.close();
    b.close();
  }
});

test("judge session retains submillisecond date", () => {
  const session = JudgeSession.make({ scriptID: "00000000-0000-4000-8000-000000000001", difficulty: "standard" });
  const payload = { ...JudgeSession.encode(session), startedAt: 818600000.123456 };
  expect(JudgeSession.encode(JudgeSession.decode(payload))).toEqual(payload);
});

test("large retention setting has valid cutoff and does not purge recent recording", async () => {
  const d = await Device.make();
  const { script } = await d.scripts.create({ title: "Synthetic", body: "Hello world." });
  const { detail, report } = Sample.take(script, new Date());
  await d.takes.save(detail, report, Sample.audioFile());
  await d.takes.delete(detail.id);
  await d.settings.update((s) => { s.recordings.clearDeletedAfterDays = 200000000; });
  const settings = await new SettingsRepository(d.container).settings();
  const cutoff = Recordings.clearingCutoff(settings.recordings, new Date());
  expect(Number.isFinite(cutoff?.getTime())).toBe(true);
  expect(await d.takes.clearExpiredRecordings()).toBe(0);
  expect(await d.takes.localAudio(detail.id)).toBeDefined();
});

test("decoded wire dates survive local take message and judge saves", async () => {
  const d = await Device.make();
  const { script } = await d.scripts.create({ title: "Synthetic", body: "Hello world." });
  const seconds = 818600000.123456;
  const { detail, report } = Sample.take(script, new Date());
  const decodedTake = TakeDetail.decode({ ...TakeDetail.encode(detail), startedAt: seconds });
  await d.takes.save(decodedTake, report, undefined);
  const thread = await d.chat.createThread(script.id, "Synthetic");
  const message = ChatMessage.make({ role: "user", parts: [{ kind: "text", text: "Hello" }] });
  const decodedMessage = ChatMessage.decode({ ...ChatMessage.encode(message), createdAt: seconds });
  await d.chat.append(decodedMessage, thread.id);
  const judge = JudgeSession.make({ scriptID: script.id, difficulty: "standard" });
  const decodedJudge = JudgeSession.decode({ ...JudgeSession.encode(judge), startedAt: seconds });
  await d.judge.save(decodedJudge);
  await d.container.withContext(["take", "message", "judge"], "readonly", async (context) => {
    expect((await context.get("take", detail.id))?.startedAtReferenceSeconds).toBe(seconds);
    expect((await context.get("message", message.id))?.createdAtReferenceSeconds).toBe(seconds);
    expect((await context.get("judge", judge.id))?.startedAtReferenceSeconds).toBe(seconds);
  });
});

test.each(["take", "message", "judge", "thread", "script"] as const)("repository orders wire dates within the same millisecond (%s)", async (kind) => {
  const d = await Device.make();
  const { script } = await d.scripts.create({ title: "Synthetic", body: "Hello world." });
  const ids = ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"];
  const early = 818600000.1231;
  const late = 818600000.1238;
  // IndexedDB key order is deliberately the reverse of the desired date order.
  const seconds = kind === "message" || kind === "script" ? [late, early] : [early, late];
  const date = new Date("2026-12-10T12:53:20.123Z");
  const { detail, report } = Sample.take(script, date);
  const thread = await d.chat.createThread(script.id, "Synthetic");
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i]!, raw = seconds[i]!;
    switch (kind) {
      case "take":
        await d.takes.save(TakeDetail.decode({ ...TakeDetail.encode(detail), id, startedAt: raw }), report, undefined);
        break;
      case "message":
        await d.chat.append(ChatMessage.decode({ ...ChatMessage.encode(ChatMessage.make({ id, role: "user", parts: [] })), createdAt: raw }), thread.id);
        break;
      case "judge":
        await d.judge.save(JudgeSession.decode({ ...JudgeSession.encode(JudgeSession.make({ id, scriptID: script.id, difficulty: "standard" })), startedAt: raw }));
        break;
      case "thread":
        await d.container.withContext(["thread"], "readwrite", (context) => context.put("thread", {
          id, scriptID: script.id, title: "Synthetic", createdAt: date, createdAtReferenceSeconds: raw, updatedAt: date, needsUpload: false,
        }));
        break;
      case "script":
        await d.container.withContext(["script"], "readwrite", (context) => context.put("script", {
          id, title: "Synthetic", body: "Hello world.", languageRaw: "en", strictnessRaw: "verbatim", localeIdentifier: "en-SG",
          sortOrder: 1, createdAt: date, createdAtReferenceSeconds: raw, updatedAt: date, needsUpload: false,
        }));
        break;
    }
  }
  const ordered = kind === "take" ? (await d.takes.takes(script.id)).map((v) => v.id)
    : kind === "message" ? (await d.chat.messages(thread.id)).map((v) => v.id)
    : kind === "judge" ? (await d.judge.sessions(script.id)).map((v) => v.id)
    : kind === "thread" ? (await d.chat.threads(script.id)).map((v) => v.id)
    : (await d.scripts.all()).map((v) => v.script.id);
  expect(ordered.filter((id) => ids.includes(id))).toEqual([...ids].reverse());
});
