import { expect, test } from "vitest";
import { MasterySnapshot, TokenMastery } from "../../src/Memorise/index.ts";
import { ScriptDocument } from "../../src/ScriptModel/index.ts";
import { AudioStore } from "../../src/Storage/AudioStore.ts";
import { StoredMastery } from "../../src/Storage/Values.ts";
import { newUUID } from "../../src/Support/UUID.ts";
import { Device, Sample } from "./TestSupport.ts";

test("recording names stay inside the recordings folder", () => {
  // IndexedDB has a dedicated recordings store rather than a directory.
  for (const name of ["../escape.m4a", "/etc/passwd", "..", ".hidden", "a/b.m4a"]) {
    expect(AudioStore.safeName(name)).toBe("invalid-name");
  }
  const id = newUUID();
  expect(AudioStore.isValidRecordingName(id.toLowerCase() + ".m4a", id)).toBe(true);
  expect(AudioStore.isValidRecordingName("../" + id.toLowerCase() + ".m4a", id)).toBe(false);
  expect(AudioStore.isValidRecordingName(newUUID().toLowerCase() + ".m4a", id)).toBe(false);
  expect(AudioStore.isValidRecordingName(id.toLowerCase() + ".sh", id)).toBe(false);
});

test("a take finished after an edit does not replace migrated mastery", async () => {
  const device = await Device.make();
  const { script } = await device.scripts.create({ title: "Refill", body: Sample.body, language: "en" });
  const oldDocument = new ScriptDocument(script);
  const started = MasterySnapshot.make({ revision: oldDocument.revision, tokens: oldDocument.tokens.map(() => TokenMastery.make({ cleanStreak: 2 })) });
  await device.scripts.saveMastery(started, script.id);
  await device.scripts.update(script.id, { body: Sample.body + " Thank you." });
  const migrated = await device.scripts.mastery(script.id);
  expect(migrated).toBeDefined();
  const late = { ...started, rounds: started.rounds + 1 };
  await device.scripts.saveMastery(late, script.id);
  expect(await device.scripts.mastery(script.id)).toEqual(migrated);
});

test("mastery from a different word split is remapped not reused", () => {
  const document = new ScriptDocument("今天我想谈谈学生的问题。", "zh");
  const characters = document.tokens.flatMap((token) => Array.from(token.text));
  expect(characters.length).toBeGreaterThan(document.tokens.length);
  const tokens = characters.map((_, index) => TokenMastery.make({ cleanTotal: index + 1 }));
  const stored = { snapshot: MasterySnapshot.make({ revision: document.revision, tokens }), tokenTexts: characters };
  const snapshot = StoredMastery.snapshotFor(stored, document);
  expect(snapshot?.revision).toBe(document.revision);
  expect(snapshot?.tokens.length).toBe(document.tokens.length);
  const sameSplit = { snapshot: MasterySnapshot.fresh(document), tokenTexts: document.tokens.map((token) => token.text) };
  expect(StoredMastery.snapshotFor(sameSplit, document)).toEqual(sameSplit.snapshot);
});
