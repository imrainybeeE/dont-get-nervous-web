import { IDBFactory } from "fake-indexeddb";
import { afterEach, expect, test, vi } from "vitest";
import { Backend } from "../src/backend/Backend.ts";
import { ScriptOptionsController, type ScriptOptionKey } from "../src/data/scriptOptions.ts";
import { FadeSettings, HintSettings } from "../../src/Memorise/index.ts";

const opened: Backend[] = [];
async function open(indexedDB = new IDBFactory()) {
  const backend = await Backend.open({ indexedDB, fetch: async () => { throw new Error("Unexpected network"); } });
  opened.push(backend);
  return backend;
}
afterEach(() => { for (const backend of opened.splice(0)) backend.close(); });
test("all script options persist through reload and reset to current defaults", async () => {
  const indexedDB = new IDBFactory(), backend = await open(indexedDB);
  await backend.settings.update(s => {
    s.newScripts.fade = FadeSettings.make({ cleanRoundsToHidden: 4 });
    s.newScripts.hints = HintSettings.make({ initialDelay: 5 });
    s.newScripts.accents = { en: "en-GB", ms: "ms-MY" };
  });
  const doc = await backend.documents.create({ title: "Speech", body: "Good morning judges." });
  const id = doc.tabs[0]!.script.id;
  const controller = new ScriptOptionsController(backend, id);
  const initial = await controller.refresh();
  expect(initial.ok).toBe(true);
  expect(Object.values(controller.getSnapshot().options!).every(x => x.matchesDefault)).toBe(true);
  expect((await controller.setFade({ cleanRoundsToHidden: 8 })).ok).toBe(true);
  expect((await controller.setHints({ enabled: false })).ok).toBe(true);
  expect((await controller.set("targetDuration", 75)).ok).toBe(true);
  expect((await controller.set("strictness", "meaning")).ok).toBe(true);
  expect((await controller.set("language", "ms")).ok).toBe(true);
  expect((await controller.set("accent", "ms-SG")).ok).toBe(true);
  backend.close();
  const reopened = await open(indexedDB), fresh = new ScriptOptionsController(reopened, id);
  await fresh.refresh();
  const opts = fresh.getSnapshot().options!;
  expect(Object.values(opts).every(x => !x.matchesDefault)).toBe(true);
  expect(opts).toMatchObject({ fade: { value: { cleanRoundsToHidden: 8 } }, hints: { value: { enabled: false } },
    targetDuration: { value: 75 }, strictness: { value: "meaning" }, language: { value: "ms" }, accent: { value: "ms-SG" } });
  for (const key of ["language", "accent", "strictness", "targetDuration", "fade", "hints"] as ScriptOptionKey[]) {
    expect((await fresh.reset(key)).ok).toBe(true);
  }
  expect(Object.values(fresh.getSnapshot().options!).every(x => x.matchesDefault)).toBe(true);
  expect(await reopened.scripts.targetDuration(id)).toBeUndefined();
  expect(await reopened.scripts.fadeSettings(id)).toEqual(FadeSettings.make({ cleanRoundsToHidden: 4 }));
  expect(await reopened.scripts.hintSettings(id)).toEqual(HintSettings.make({ initialDelay: 5 }));
  expect((await reopened.scripts.script(id))?.script).toMatchObject({ language: "en", strictness: "verbatim", localeIdentifier: "en-GB" });
});

test("subscription replay has no writes; concurrent partial edits compose and invalid input does not persist", async () => {
  const backend = await open();
  const doc = await backend.documents.create({ title: "Speech", body: "Good morning judges." });
  const id = doc.tabs[0]!.script.id;
  const controller = new ScriptOptionsController(backend, id);
  const write = vi.spyOn(backend.scripts, "setFadeSettings");
  const first = vi.fn(), second = vi.fn();
  controller.subscribe(first)();
  const stop = controller.subscribe(second);
  await controller.refresh();
  expect(controller.getSnapshot()).toBe(controller.getSnapshot());
  expect(write).not.toHaveBeenCalled();
  await Promise.all([controller.setFade({ cleanRoundsToInitial: 2 }), controller.setFade({ cleanRoundsToHidden: 7 })]);
  expect(await backend.scripts.fadeSettings(id)).toMatchObject({ cleanRoundsToInitial: 2, cleanRoundsToHidden: 7 });
  expect((await controller.set("targetDuration", -1)).ok).toBe(false);
  expect(await backend.scripts.targetDuration(id)).toBeUndefined();
  const notified = second.mock.calls.length;
  stop();
  await controller.refresh();
  expect(second).toHaveBeenCalledTimes(notified);
  await backend.documents.deleteTab(id);
  expect((await controller.setFade({ cleanRoundsToHidden: 9 })).ok).toBe(false);
  expect((await controller.refresh()).ok).toBe(false);
});

test("matching defaults do not imply durable inheritance, including explicit equal writes and resets", async () => {
  const indexedDB = new IDBFactory(), backend = await open(indexedDB);
  const doc = await backend.documents.create({ title: "Speech", body: "Good morning judges." });
  const id = doc.tabs[0]!.script.id;
  const controller = new ScriptOptionsController(backend, id);
  await controller.refresh();
  expect((await controller.set("strictness", "verbatim")).ok).toBe(true);
  expect((await controller.reset("fade")).ok).toBe(true);
  expect((await controller.set("accent", "en-SG")).ok).toBe(true);
  expect(Object.values(controller.getSnapshot().options!).every(x => x.matchesDefault)).toBe(true);
  await backend.settings.update(s => {
    s.newScripts.language = "ms";
    s.newScripts.strictness = "meaning";
    s.newScripts.accents = { en: "en-GB" };
    s.newScripts.fade = FadeSettings.make({ cleanRoundsToHidden: 6 });
    s.newScripts.hints = HintSettings.make({ initialDelay: 7 });
  });
  backend.close();
  const reopened = await open(indexedDB), fresh = new ScriptOptionsController(reopened, id);
  await fresh.refresh();
  expect(fresh.getSnapshot().options).toMatchObject({
    fade: { value: FadeSettings.default, defaultValue: FadeSettings.make({ cleanRoundsToHidden: 6 }), matchesDefault: false },
    hints: { value: HintSettings.default, defaultValue: HintSettings.make({ initialDelay: 7 }), matchesDefault: false },
    language: { value: "en", defaultValue: "ms", matchesDefault: false },
    strictness: { value: "verbatim", defaultValue: "meaning", matchesDefault: false },
    accent: { value: "en-SG", defaultValue: "en-GB", matchesDefault: false },
    targetDuration: { value: undefined, defaultValue: undefined, matchesDefault: true },
  });
  expect((await fresh.reset("fade")).ok).toBe(true);
  expect(fresh.getSnapshot().options?.fade.matchesDefault).toBe(true);
  await reopened.settings.update(s => { s.newScripts.fade = FadeSettings.make({ cleanRoundsToHidden: 9 }); });
  await fresh.refresh();
  expect(fresh.getSnapshot().options?.fade).toMatchObject({
    value: { cleanRoundsToHidden: 6 }, defaultValue: { cleanRoundsToHidden: 9 }, matchesDefault: false,
  });
});
