import { expect, test } from "vitest";
import { ChatMessage, CoachToolError, ScriptEditProposal } from "../../src/CoachAgent/index.ts";
import { FadeSettings, HintSettings, MasterySnapshot, TokenMastery } from "../../src/Memorise/index.ts";
import { ScriptDocument } from "../../src/ScriptModel/index.ts";
import { StoredCoachToolbox } from "../../src/Storage/index.ts";
import { distantPast, SyncTime } from "../../src/Storage/Values.ts";
import { newUUID } from "../../src/Support/UUID.ts";
import { Device, Sample, blobText, sleep } from "./TestSupport.ts";

const create = (d: Device, title = "Pitch", body = Sample.body) => d.scripts.create({ title, body, language: "en" });
const ids = (records: { script: { id: string } }[]) => records.map((r) => r.script.id);

test("create list and update", async () => {
  const d = await Device.make();
  const first = await create(d);
  const second = await d.scripts.create({ title: "Sajak", body: "Bulan bersinar terang.", language: "ms", strictness: "meaning" });
  expect(ids(await d.scripts.all())).toEqual([first.script.id, second.script.id]);
  expect(second.script.localeIdentifier).toBe("ms-MY");
  expect(second.script.strictness).toBe("meaning");
  const updated = await d.scripts.update(first.script.id, { title: "Refill pitch", locale: "en-GB", strictness: "meaning" });
  expect(updated.script.title).toBe("Refill pitch");
  expect(updated.script.body).toBe(Sample.body);
  expect(updated.script.localeIdentifier).toBe("en-GB");
  expect(updated.script.strictness).toBe("meaning");
  expect(await d.scripts.script(first.script.id)).toEqual(updated);
  const switched = await d.scripts.update(second.script.id, { language: "en" });
  expect(switched.script.localeIdentifier).toBe("en-SG");
});

test("every mutation stamps and queues upload", async () => {
  const d = await Device.make(), { script } = await create(d);
  let previous = (await d.scriptRecord(script.id)).updatedAt;
  await d.setScriptNeedsUpload(false, script.id);
  const mutations = [
    () => d.scripts.update(script.id, { title: "New" }),
    () => d.scripts.delete(script.id),
    () => d.scripts.restore(script.id),
  ];
  for (const mutation of mutations) {
    await mutation();
    const record = await d.scriptRecord(script.id);
    expect(record.updatedAt.getTime()).toBeGreaterThan(previous.getTime());
    expect(record.needsUpload).toBe(true);
    previous = record.updatedAt;
  }
  // Settings and archiving stamp the settings record, never the script.
  const settingsMutations = [
    () => d.scripts.archive(script.id),
    () => d.scripts.unarchive(script.id),
    () => d.scripts.setFadeSettings(FadeSettings.make({ style: "wordsVanish" }), script.id),
    () => d.scripts.setHintSettings(HintSettings.make({ enabled: false }), script.id),
    () => d.scripts.setTargetDuration(90, script.id),
  ];
  const scriptStamp = previous;
  let settingsStamp = distantPast();
  for (const mutation of settingsMutations) {
    await mutation();
    const settings = await d.settingsRecord(script.id);
    expect(settings).toBeDefined();
    if (!settings) throw Error("missing settings record");
    expect(settings.updatedAt.getTime()).toBeGreaterThan(settingsStamp.getTime());
    expect(settings.needsUpload).toBe(true);
    expect((await d.scriptRecord(script.id)).updatedAt).toEqual(scriptStamp);
    settingsStamp = settings.updatedAt;
  }
});

test("archive and unarchive", async () => {
  const d = await Device.make(), { script } = await create(d);
  const archived = await d.scripts.archive(script.id);
  expect(archived.archivedAt).toBeDefined();
  expect(await d.scripts.all()).toEqual([]);
  expect(ids(await d.scripts.all({ includeArchived: true }))).toEqual([script.id]);
  await d.scripts.unarchive(script.id);
  expect(ids(await d.scripts.all())).toEqual([script.id]);
});

test("soft delete and restore", async () => {
  const d = await Device.make(), { script } = await create(d);
  await d.scripts.delete(script.id);
  expect(await d.scripts.all({ includeArchived: true })).toEqual([]);
  expect(ids(await d.scripts.deleted())).toEqual([script.id]);
  expect((await d.scripts.script(script.id))?.deletedAt).toBeDefined();
  const restored = await d.scripts.restore(script.id);
  expect(restored.deletedAt).toBeUndefined();
  expect(restored.script.body).toBe(Sample.body);
  expect(ids(await d.scripts.all())).toEqual([script.id]);
  expect(await d.scripts.deleted()).toEqual([]);
});

test("unknown script throws not found", async () => {
  const d = await Device.make();
  await expect(d.scripts.update(newUUID(), { title: "x" })).rejects.toMatchObject({ reason: { kind: "notFound" } });
  expect(await d.scripts.script(newUUID())).toBeUndefined();
});

test("editing the body migrates mastery", async () => {
  const d = await Device.make();
  const oldBody = "Plastic bottles pile up. We built a refill station.";
  const newBody = "Plastic bottles pile up everywhere. We built a refill station.";
  const { script } = await create(d, "Pitch", oldBody);
  const oldDocument = new ScriptDocument(oldBody, "en");
  const mastery = MasterySnapshot.fresh(oldDocument);
  mastery.tokens.forEach((_, i) => { mastery.tokens[i] = TokenMastery.make({ cleanStreak: i + 1, cleanTotal: i + 1 }); });
  mastery.rounds = 4;
  await d.scripts.saveMastery(mastery, script.id);
  expect(await d.scripts.mastery(script.id)).toEqual(mastery);
  await d.scripts.update(script.id, { title: "Only the title" });
  expect(await d.scripts.mastery(script.id)).toEqual(mastery);
  await d.scripts.update(script.id, { body: newBody });
  const newDocument = new ScriptDocument(newBody, "en"), migrated = await d.scripts.mastery(script.id);
  expect(migrated).toBeDefined();
  if (!migrated) throw Error("missing migrated mastery");
  expect(migrated.revision).toBe(newDocument.revision);
  expect(migrated.rounds).toBe(4);
  expect(migrated.tokens.length).toBe(newDocument.tokens.length);
  const everywhere = newDocument.tokens.findIndex((token) => token.text === "everywhere");
  expect(everywhere).toBeGreaterThanOrEqual(0);
  expect(migrated.tokens[everywhere]).toEqual(TokenMastery.make());
  oldDocument.tokens.forEach((token, oldIndex) => {
    const newIndex = oldIndex < everywhere ? oldIndex : oldIndex + 1;
    expect(newDocument.tokens[newIndex]?.text).toBe(token.text);
    expect(migrated.tokens[newIndex]).toEqual(mastery.tokens[oldIndex]);
  });
});

test("mastery for another revision is not returned", async () => {
  const d = await Device.make(), { script } = await create(d);
  expect(await d.scripts.mastery(script.id)).toBeUndefined();
  const stale = MasterySnapshot.fresh(new ScriptDocument("Something else entirely.", "en"));
  await d.scripts.saveMastery(stale, script.id);
  expect(await d.scripts.mastery(script.id)).toBeUndefined();
});

test("settings and target duration", async () => {
  const d = await Device.make(), { script } = await create(d);
  expect(await d.scripts.fadeSettings(script.id)).toEqual(FadeSettings.default);
  expect(await d.scripts.hintSettings(script.id)).toEqual(HintSettings.default);
  expect(await d.scripts.targetDuration(script.id)).toBeUndefined();
  const fade = FadeSettings.make({ style: "keyWordsLast", cleanRoundsToInitial: 2, cleanRoundsToHidden: 3, onMiss: "stepBack", keepSentenceStarts: true });
  const hints = HintSettings.make({ enabled: true, initialDelay: 5, fullDelay: 2, sentenceEndMultiplier: 2 });
  await d.scripts.setFadeSettings(fade, script.id);
  await d.scripts.setHintSettings(hints, script.id);
  await d.scripts.setTargetDuration(120, script.id);
  expect(await d.scripts.fadeSettings(script.id)).toEqual(fade);
  expect(await d.scripts.hintSettings(script.id)).toEqual(hints);
  expect(await d.scripts.targetDuration(script.id)).toBe(120);
  expect((await d.scripts.script(script.id))?.targetDuration).toBe(120);
  await d.scripts.setTargetDuration(undefined, script.id);
  expect(await d.scripts.targetDuration(script.id)).toBeUndefined();
});

test("reorder", async () => {
  const d = await Device.make();
  const a = await create(d, "A", "One."), b = await create(d, "B", "Two."), c = await create(d, "C", "Three.");
  const stamped = (await d.scriptRecord(c.script.id)).updatedAt;
  await d.scripts.reorder([c.script.id, a.script.id, b.script.id]);
  expect(ids(await d.scripts.all())).toEqual([c.script.id, a.script.id, b.script.id]);
  expect((await d.scriptRecord(c.script.id)).updatedAt).toEqual(stamped);
});

test("save moves audio into the store", async () => {
  const d = await Device.make(), { script } = await create(d);
  const take = Sample.take(script, new Date(1800000000000), new Set([3]));
  const recording = Sample.audioFile();
  const stored = await d.takes.save(take.detail, take.report, recording);
  // Browser Blobs have no source path to remove; verify the dedicated recordings store and key.
  const name = take.detail.id.toLowerCase() + ".m4a";
  const audio = await d.takes.localAudio(stored.id);
  expect(audio).toBeDefined();
  expect(await d.audio.fileExists(name)).toBe(true);
  expect(await blobText(await d.audio.read(name))).toBe("caff-fake-audio");
  expect(await blobText(audio)).toBe("caff-fake-audio");
  expect(stored.hasAudio).toBe(true);
  expect(stored.mode).toEqual({ kind: "fullRun" });
  expect(stored.fromMemory).toBe(take.report.fromMemory);
  expect(stored.accuracy).toBe(take.report.accuracy);
  expect(stored.revision).toBe(take.detail.revision);
  expect(await d.takes.detail(stored.id)).toEqual({ ...take.detail, audioFileName: name });
  expect(await d.takes.report(stored.id)).toEqual(take.report);
});

test("takes are newest first and soft deletable", async () => {
  const d = await Device.make(), { script } = await create(d);
  const older = Sample.take(script, new Date(1800000000000)), newer = Sample.take(script, new Date(1800000600000));
  await d.takes.save(older.detail, older.report, undefined);
  await d.takes.save(newer.detail, newer.report, undefined);
  expect((await d.takes.takes(script.id)).map((t) => t.id)).toEqual([newer.detail.id, older.detail.id]);
  expect(await d.takes.localAudio(older.detail.id)).toBeUndefined();
  expect(await d.takes.takes(newUUID())).toEqual([]);
  await d.takes.delete(newer.detail.id);
  expect((await d.takes.takes(script.id)).map((t) => t.id)).toEqual([older.detail.id]);
  expect((await d.takes.deletedTakes(script.id)).map((t) => t.id)).toEqual([newer.detail.id]);
  await d.takes.restore(newer.detail.id);
  expect((await d.takes.takes(script.id)).map((t) => t.id)).toEqual([newer.detail.id, older.detail.id]);
  expect(await d.takes.deletedTakes(script.id)).toEqual([]);
});

test("saving the same take twice keeps one", async () => {
  const d = await Device.make(), { script } = await create(d), take = Sample.take(script, new Date());
  await d.takes.save(take.detail, take.report, undefined);
  await d.takes.save(take.detail, take.report, undefined);
  expect(await d.takes.takes(script.id)).toHaveLength(1);
});

test("threads and messages", async () => {
  const d = await Device.make(), scriptID = newUUID();
  const first = await d.chat.createThread(scriptID, "Opening help");
  await sleep(5);
  const second = await d.chat.createThread(scriptID, "Pacing");
  expect((await d.chat.threads(scriptID)).map((t) => t.id)).toEqual([second.id, first.id]);
  const renamed = await d.chat.renameThread(first.id, "Opening line");
  expect(renamed.title).toBe("Opening line");
  const start = new Date(1800000000000);
  const question = ChatMessage.make({ role: "user", parts: [{ kind: "context", text: "Script: Pitch" }, { kind: "text", text: "How do I start?" }], createdAt: start });
  const answer = ChatMessage.make({ role: "assistant", parts: [{ kind: "text", text: "Slowly." }], provider: "claude", createdAt: new Date(start.getTime() + 2000) });
  await d.chat.append(answer, first.id);
  await d.chat.append(question, first.id);
  await d.chat.append(question, first.id);
  expect(await d.chat.messages(first.id)).toEqual([question, answer]);
  expect(await d.chat.messages(second.id)).toEqual([]);
});

test("proposals", async () => {
  const d = await Device.make(), scriptID = newUUID(), threadID = newUUID();
  const first = ScriptEditProposal.make({ scriptID, original: "two hundred", replacement: "200", reason: "Shorter" });
  const second = ScriptEditProposal.make({ scriptID, original: "refill", replacement: "water refill", reason: "Clearer" });
  await d.chat.save(first, threadID);
  await sleep(5);
  await d.chat.save(second, undefined);
  expect(await d.chat.pending(scriptID)).toEqual([first, second]);
  const accepted = await d.chat.setStatus("accepted", first.id);
  expect(accepted.status).toBe("accepted");
  expect(await d.chat.pending(scriptID)).toEqual([second]);
  await d.chat.setStatus("rejected", second.id);
  expect(await d.chat.pending(scriptID)).toEqual([]);
  await expect(d.chat.setStatus("accepted", newUUID())).rejects.toMatchObject({ reason: { kind: "notFound" } });
});

const toolboxFor = (d: Device, scriptID: string, threadID?: string) =>
  new StoredCoachToolbox({ scriptID, threadID, scripts: d.scripts, takes: d.takes, chat: d.chat });

test("answers from stored takes", async () => {
  const d = await Device.make(), { script } = await create(d, "Refill");
  const document = new ScriptDocument(script);
  const bottles = document.tokens.findIndex((token) => token.text === "bottles");
  expect(bottles).toBeGreaterThanOrEqual(0);
  const take = Sample.take(script, new Date(1800000000000), new Set([bottles]));
  await d.takes.save(take.detail, take.report, undefined);
  const toolbox = toolboxFor(d, script.id);
  expect(await toolbox.sentenceCount()).toBe(document.sentences.length);
  expect(await toolbox.script("idea")).toContain("refill station");
  const history = await toolbox.rehearsalHistory(5);
  expect(history).toContain(`Take ${take.detail.id}`);
  expect(history).toContain("Full run");
  expect(history).toContain(`${Math.round(take.report.fromMemory * 100)}% from memory`);
  const details = await toolbox.takeDetails(take.detail.id);
  expect(details).toContain("Missed words: bottles");
  expect(details).toContain("P1:");
  const token = document.tokens[bottles];
  if (!token) throw Error("missing bottles");
  expect(await toolbox.troubleSpots(3)).toContain(`S${token.sentence + 1}: went wrong in 1 of the last 1 takes`);
});

test("takes of an older text keep only their totals", async () => {
  const d = await Device.make(), { script } = await create(d, "Refill");
  const take = Sample.take(script, new Date(), new Set([0]));
  await d.takes.save(take.detail, take.report, undefined);
  await d.scripts.update(script.id, { body: Sample.body + " Thank you." });
  const details = await toolboxFor(d, script.id).takeDetails(take.detail.id);
  expect(details).toContain("Missed words: none");
  expect(details).toContain("% accurate");
});

test("proposing an edit saves it as pending", async () => {
  const d = await Device.make(), { script } = await create(d, "Refill");
  const { id: threadID } = await d.chat.createThread(script.id, "Edits");
  const toolbox = toolboxFor(d, script.id, threadID);
  const proposal = await toolbox.proposeScriptEdit("two hundred", "200", "Easier to say");
  expect(proposal.scriptID).toBe(script.id);
  expect(proposal.status).toBe("pending");
  expect(await d.chat.pending(script.id)).toEqual([proposal]);
  await expect(toolbox.proposeScriptEdit("not in the script", "x", "y")).rejects.toBeInstanceOf(CoachToolError);
  expect(await d.chat.pending(script.id)).toHaveLength(1);
});

test("deleted script is reported to the coach", async () => {
  const d = await Device.make(), { script } = await create(d, "Refill");
  await d.scripts.delete(script.id);
  await expect(toolboxFor(d, script.id).sentenceCount()).rejects.toBeInstanceOf(CoachToolError);
});

test("text round trips whole milliseconds", () => {
  const date = SyncTime.date(1796900923456);
  expect(SyncTime.text(date)).toBe("2026-12-10T11:08:43.456Z");
  expect(SyncTime.parse(SyncTime.text(date))).toEqual(date);
  expect(SyncTime.parse("2026-12-10T11:08:43Z")).toEqual(SyncTime.date(1796900923000));
  expect(SyncTime.parse("garbage")).toBeUndefined();
  expect(SyncTime.text(SyncTime.date(5))).toBe("1970-01-01T00:00:00.005Z");
});

test("local stamps always move forward", () => {
  const future = SyncTime.date(Date.now() + 60000);
  expect(SyncTime.millis(SyncTime.stamp(future))).toBe(SyncTime.millis(future) + 1);
});
