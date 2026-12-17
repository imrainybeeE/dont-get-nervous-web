// Settings, including JudgeRepository.
import { expect, test } from "vitest";
import { JudgeAnswer, JudgeExchange, JudgeFeedback, JudgeQuestion, type SecretStore } from "../../src/CoachAgent/index.ts";
import { FadeSettings, HintSettings } from "../../src/Memorise/index.ts";
import { ScriptLanguage } from "../../src/ScriptModel/index.ts";
import { AI, AppSettings, InMemoryRemoteStore, JudgeSession, RemoteStoreError, SyncReport } from "../../src/Storage/index.ts";
import { JSONCoding } from "../../src/Storage/Values.ts";
import { Device, Sample } from "./TestSupport.ts";

const create = (d: Device) => d.scripts.create({ title: "Refill", body: Sample.body, language: "en" });
const days = 86400000;

test("nothing stored reads as the defaults", async () => {
  const d = await Device.make(), settings = await d.settings.settings();
  expect(settings).toEqual(AppSettings.make());
  expect(settings.ai.providers).toEqual(["claude", "gemini", "openRouter"]);
  expect(settings.ai.openRouterModel).toBe("nvidia/nemotron-3.5-super-vl:free");
  expect(settings.recordings.keepAudio).toBe(true);
  expect(settings.recordings.clearDeletedAfterDays).toBe(30);
});

test("new scripts use the defaults", async () => {
  const d = await Device.make();
  const fade = FadeSettings.make({ style: "wordsVanish" });
  const hints = HintSettings.make({ enabled: true, initialDelay: 5, fullDelay: 2, sentenceEndMultiplier: 2 });
  await d.settings.update((s) => {
    s.newScripts.language = "ms";
    s.newScripts.accents = { en: "en-SG" };
    s.newScripts.strictness = "meaning";
    s.newScripts.fade = fade;
    s.newScripts.hints = hints;
  });
  const { script: blank } = await d.scripts.create({ title: "Baru", body: "Selamat pagi." });
  expect(blank.language).toBe("ms");
  expect(blank.localeIdentifier).toBe(ScriptLanguage.defaultLocaleIdentifier("ms"));
  expect(blank.strictness).toBe("meaning");
  expect(await d.scripts.fadeSettings(blank.id)).toEqual(fade);
  expect(await d.scripts.hintSettings(blank.id)).toEqual(hints);
  const { script: english } = await d.scripts.create({ title: "Pitch", body: "Good morning.", language: "en", strictness: "verbatim" });
  expect(english.localeIdentifier).toBe("en-SG");
  expect(english.strictness).toBe("verbatim");
  await d.settings.update((s) => { s.newScripts.accents.zh = "zh-TW"; });
  const switched = await d.scripts.update(english.id, { language: "zh" });
  expect(switched.script.localeIdentifier).toBe("zh-TW");
});

test("plain defaults create no settings record", async () => {
  const d = await Device.make();
  const { script } = await d.scripts.create({ title: "Pitch", body: "Good morning.", language: "en" });
  expect(await d.settingsRecord(script.id)).toBeUndefined();
});

test("missing and unknown fields read as defaults", () => {
  const decode = (text: string) => JSONCoding.decode(AppSettings.decode, new TextEncoder().encode(text));
  const partial = decode('{"recordings":{"keepAudio":false}}');
  expect(partial.recordings.keepAudio).toBe(false);
  expect(partial.recordings.clearDeletedAfterDays).toBe(30);
  expect(partial.ai).toEqual(AppSettings.AI.make());
  expect(partial.newScripts).toEqual(AppSettings.NewScripts.make());
  const never = decode('{"recordings":{"clearDeletedAfterDays":null}}');
  expect(never.recordings.clearDeletedAfterDays).toBeUndefined();
  const odd = decode('{"ai":{"providers":["gemini","onDevice","gemini","claude"],"judgeDifficulty":"fierce"},"futureField":1}');
  expect(odd.ai.providers).toEqual(["gemini", "claude"]);
  expect(odd.ai.judgeDifficulty).toBe("standard");
  const changed = AppSettings.make();
  changed.ai.judgeDifficulty = "tough";
  changed.newScripts.accents = { en: "en-GB" };
  expect(JSONCoding.decode(AppSettings.decode, JSONCoding.encode(AppSettings.encode(changed)))).toEqual(changed);
});

test("providers follow the chosen order and model", () => {
  const noSecrets: SecretStore = { secret: () => undefined, readSecret: async () => undefined, setSecret: () => {} };
  const ai = AI.make();
  ai.providers = ["gemini", "openRouter"];
  ai.openRouterModel = "deepseek/deepseek-v4-flash:free";
  const providers = AI.makeProviders(ai, noSecrets);
  expect(providers.map((p) => p.id)).toEqual(["gemini", "openRouter"]);
  // OpenRouterProvider is a plain-data interface with a factory, not a class.
  const router = providers[1];
  expect(router?.id).toBe("openRouter");
  expect(router && "model" in router ? router.model : undefined).toBe("deepseek/deepseek-v4-flash:free");
  ai.providers = [];
  expect(AI.makeProviders(ai, noSecrets)).toEqual([]);
});

test("takes are saved without audio when recording is off", async () => {
  const d = await Device.make();
  await d.settings.update((s) => { s.recordings.keepAudio = false; });
  const { script } = await create(d), take = Sample.take(script, new Date());
  const stored = await d.takes.save(take.detail, take.report, Sample.audioFile());
  expect(stored.hasAudio).toBe(false);
  // Blobs are immutable; no source file to delete. The recording must never enter IndexedDB.
  expect(await d.takes.localAudio(stored.id)).toBeUndefined();
  expect(await d.audio.fileExists(take.detail.id.toLowerCase() + ".m4a")).toBe(false);
});

test("sync clears deleted recordings after the chosen days", async () => {
  const remote = new InMemoryRemoteStore(), d = await Device.make(remote);
  const { script } = await create(d), take = Sample.take(script, new Date());
  await d.takes.save(take.detail, take.report, Sample.audioFile());
  await d.sync.syncNow(); await d.takes.delete(take.detail.id);
  await d.sync.syncNow();
  await d.settings.update((s) => { s.recordings.clearDeletedAfterDays = undefined; });
  await d.sync.syncNow();
  expect((await d.takes.deletedTakes(script.id))[0]?.hasAudio).toBe(true);
  expect(remote.allFiles.some((f) => f.name.startsWith("audio-"))).toBe(true);
  await d.settings.update((s) => { s.recordings.clearDeletedAfterDays = 0; });
  await d.sync.syncNow();
  expect((await d.takes.deletedTakes(script.id))[0]?.hasAudio).toBe(false);
  expect(remote.allFiles.some((f) => f.name.startsWith("audio-"))).toBe(false);
});

test("a device that doesn't sync clears expired recordings itself", async () => {
  const d = await Device.make(), { script } = await create(d), take = Sample.take(script, new Date());
  await d.takes.save(take.detail, take.report, Sample.audioFile());
  await d.takes.delete(take.detail.id);
  expect(await d.takes.clearExpiredRecordings()).toBe(0);
  expect(await d.takes.clearExpiredRecordings(new Date(Date.now() + 31 * days))).toBe(1);
});

test("never clearing survives saving and sync", async () => {
  const remote = new InMemoryRemoteStore(), d = await Device.make(remote);
  await d.settings.update((s) => { s.recordings.clearDeletedAfterDays = undefined; });
  expect((await d.settings.settings()).recordings.clearDeletedAfterDays).toBeUndefined();
  const { script } = await create(d), take = Sample.take(script, new Date());
  await d.takes.save(take.detail, take.report, Sample.audioFile());
  await d.takes.delete(take.detail.id);
  await d.setTakeDeletedAt(new Date(Date.now() - 400 * days), take.detail.id);
  await d.sync.syncNow();
  expect((await d.takes.deletedTakes(script.id))[0]?.hasAudio).toBe(true);
  const other = await Device.make(remote);
  await other.sync.syncNow();
  expect((await other.settings.settings()).recordings.clearDeletedAfterDays).toBeUndefined();
});

test("two devices changing different settings both keep theirs", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  await a.sync.syncNow(); await b.sync.syncNow();
  await a.settings.update((s) => { s.ai.judgeDifficulty = "tough"; });
  await b.settings.update((s) => { s.newScripts.accents.en = "en-SG"; });
  await a.sync.syncNow(); await b.sync.syncNow(); await a.sync.syncNow();
  for (const d of [a, b]) {
    const settings = await d.settings.settings();
    expect(settings.ai.judgeDifficulty).toBe("tough");
    expect(settings.newScripts.accents).toEqual({ en: "en-SG" });
  }
});

test("a new device only sends the settings it changed", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote);
  await a.settings.update((s) => { s.recordings.clearDeletedAfterDays = 90; });
  const { script } = await create(a), take = Sample.take(script, new Date());
  await a.takes.save(take.detail, take.report, Sample.audioFile());
  await a.sync.syncNow(); await a.takes.delete(take.detail.id);
  await a.setTakeDeletedAt(new Date(Date.now() - 60 * days), take.detail.id);
  await a.sync.syncNow();
  const b = await Device.make(remote);
  await b.settings.update((s) => { s.recordings.keepAudio = false; });
  await b.sync.syncNow(); await a.sync.syncNow();
  for (const d of [a, b]) {
    const settings = await d.settings.settings();
    expect(settings.recordings.clearDeletedAfterDays).toBe(90);
    expect(settings.recordings.keepAudio).toBe(false);
  }
  expect((await a.takes.deletedTakes(script.id))[0]?.hasAudio).toBe(true);
  expect(remote.allFiles.some((f) => f.name.startsWith("audio-"))).toBe(true);
});

test("a sync that missed a file clears nothing", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  await a.settings.update((s) => { s.recordings.clearDeletedAfterDays = 0; });
  const { script } = await create(a), take = Sample.take(script, new Date());
  await a.takes.save(take.detail, take.report, Sample.audioFile());
  await a.sync.syncNow(); await a.takes.delete(take.detail.id);
  await b.scripts.create({ title: "Other", body: "Hello.", language: "en" });
  await b.sync.syncNow();
  remote.beforeNext("download", async () => { throw new RemoteStoreError({ kind: "network", message: "offline" }); });
  expect((await a.sync.syncNow()).errors).toBe(1);
  expect((await a.takes.deletedTakes(script.id))[0]?.hasAudio).toBe(true);
  await a.sync.syncNow();
  expect((await a.takes.deletedTakes(script.id))[0]?.hasAudio).toBe(false);
});

test("settings sync to other devices", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const changed = await a.settings.update((s) => { s.ai.judgeDifficulty = "tough"; });
  expect(await a.sync.syncNow()).toEqual(SyncReport.make({ pushed: 1 }));
  expect(await b.sync.syncNow()).toEqual(SyncReport.make({ pulled: 1 }));
  expect(await b.settings.settings()).toEqual(changed);
});

test("sessions are saved listed and synced", async () => {
  const remote = new InMemoryRemoteStore(), a = await Device.make(remote), b = await Device.make(remote);
  const { script } = await create(a);
  const session = JudgeSession.make({ scriptID: script.id, difficulty: "tough", startedAt: new Date(1800000000000) });
  await a.judge.save(session);
  session.exchanges.push(JudgeExchange.make({
    question: JudgeQuestion.make("Why?", [1]), answer: JudgeAnswer.make({ text: "Because", duration: 1 }),
    feedback: JudgeFeedback.make({ coverage: "partial", strengths: "Clear", nextTime: "Add a number" }),
    askedBy: "openRouter", askedAt: new Date(1800000010000),
  }));
  await a.judge.save(session);
  const older = JudgeSession.make({ scriptID: script.id, difficulty: "gentle", startedAt: new Date(1700000000000) });
  await a.judge.save(older);
  expect(await a.judge.sessions(script.id)).toEqual([session, older]);
  await a.sync.syncNow(); await b.sync.syncNow();
  expect(await b.judge.sessions(script.id)).toEqual([session, older]);
  await b.judge.delete(older.id); await b.sync.syncNow(); await a.sync.syncNow();
  expect(await a.judge.sessions(script.id)).toEqual([session]);
});
