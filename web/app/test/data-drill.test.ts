import { IDBFactory } from "fake-indexeddb";
import { afterEach, expect, test, vi } from "vitest";
import { Backend } from "../src/backend/Backend.ts";
import { createDrill, drillCounts, drillRanges, drillSize, drillTroubleWords, resolveDrillRange, DrillHistory } from "../src/data/drill.ts";
import { ManualSessionClock } from "../../src/Rehearsal/index.ts";
import { ScriptDocument } from "../../src/ScriptModel/index.ts";
import { TakeDetail, TakeMode, ReportBuilder } from "../../src/RehearsalAnalysis/index.ts";
import { HeardWord, TokenStatus } from "../../src/ScriptTracking/index.ts";

const opened: Backend[] = [];
async function setup() {
  const clock = new ManualSessionClock();
  const backend = await Backend.open({ indexedDB: new IDBFactory(), clock, fetch: async () => { throw new Error("Unexpected network"); } });
  opened.push(backend);
  const doc = await backend.documents.create({ title: "Practice", body: "# Intro\nGood morning judges. Welcome friends." });
  const script = doc.tabs[0]!.script;
  return { backend, clock, script, document: new ScriptDocument(script) };
}
afterEach(() => { for (const backend of opened.splice(0)) backend.close(); vi.restoreAllMocks(); });

test("section, sentence and custom ranges use spoken token indices and reject invalid input", async () => {
  const { document, backend, script } = await setup();
  const ranges = drillRanges(document);
  expect(ranges.map(r => r.tokens)).toEqual([
    { lowerBound: 0, upperBound: 5 }, { lowerBound: 0, upperBound: 3 }, { lowerBound: 3, upperBound: 5 },
  ]);
  expect(resolveDrillRange(document, { kind: "custom", tokens: { lowerBound: 1, upperBound: 3 } })).toMatchObject({ ok: true, value: { text: "morning judges" } });
  for (const tokens of [{lowerBound: 0, upperBound: 0}, {lowerBound: -1, upperBound: 1}, {lowerBound: 2, upperBound: 6}, {lowerBound: 0.5, upperBound: 1}])
    expect(resolveDrillRange(document, {kind: "custom", tokens})).toMatchObject({ ok: false, error: { reason: "invalidRange" } });
  const chosen = ranges[1]!;
  expect(await createDrill(backend, script.id, chosen, 0)).toMatchObject({ ok: false, error: { reason: "invalidPassCount" } });
  await backend.scripts.update(script.id, { body: "Changed speech." });
  expect(await createDrill(backend, script.id, chosen, 2)).toMatchObject({ ok: false, error: { reason: "scriptChanged" } });
});

test("sentence drill uses demo speech and backend pass accounting, including failed and dirty attempts", async () => {
  const { backend, clock, script, document } = await setup();
  const selection = resolveDrillRange(document, { kind: "sentence", index: 0 });
  if (!selection.ok) throw new Error("Invalid fixture");
  const factory = vi.spyOn(backend, "createRehearsalSession");
  const result = await createDrill(backend, script.id, selection.value, 3, { demo: true, demoEvents: [
    { kind: "final", at: 0, words: ["Good", "morning", "judges"].map(text => HeardWord.make(text, 0, 0, 0.99)) },
    { kind: "ended", at: 100 },
  ] });
  if (!result.ok) throw new Error("Could not create drill");
  const controller = result.value;
  const listener = vi.fn();
  controller.subscribe(listener)();
  const stop = controller.subscribe(listener);
  expect(factory).not.toHaveBeenCalled();
  await controller.start();
  const session = await factory.mock.results[0]!.value;
  const say = (text: string) => {
    const start = clock.now;
    const words = text.split(" ").map((word, i) => HeardWord.make(word, start + i * 0.2, start + (i + 1) * 0.2, 0.99));
    clock.advance(words.length * 0.2);
    session.handle({ kind: "final", words, at: clock.now });
  };
  expect(drillCounts(controller.getSnapshot().drill)).toMatchObject({ passes: 1, cleanAttempts: 1, cleanStreak: 1 });
  say("Good morning");
  controller.jump(0);
  expect(drillCounts(controller.getSnapshot().drill)).toMatchObject({ passes: 2, cleanAttempts: 1, cleanStreak: 0 });
  say("Good morning");
  controller.jump(1);
  say("morning judges");
  expect(controller.getSnapshot().drill?.passes.map(p => p.clean)).toEqual([true, false, false]);
  expect(drillCounts(controller.getSnapshot().drill)).toMatchObject({ passes: 3, cleanAttempts: 1, cleanStreak: 0 });
  stop();
  const saved = await controller.finish();
  expect(saved).toBeDefined();
  expect(await backend.takeLibrary(true).takes.takes(script.id)).toHaveLength(1);
  expect(await backend.takeLibrary(false).takes.takes(script.id)).toHaveLength(0);
  const detail = await backend.takeLibrary(true).takes.detail(saved!.id);
  expect(detail?.drillPasses.map(p => p.clean)).toEqual([true, false, false]);
  const history = new DrillHistory(backend, script, selection.value, true);
  const notify = vi.fn();
  history.subscribe(notify)();
  const unsubscribe = history.subscribe(notify);
  await history.refresh();
  expect(history.getSnapshot().loading).toBe(false);
  unsubscribe();
  expect(await drillTroubleWords(backend, script, selection.value, false)).toEqual({ ok: true, value: [] });
});

test("trouble words count scoped misses and hints, exclude other revisions and deleted takes", async () => {
  const { backend, script, document } = await setup();
  const selected = resolveDrillRange(document, { kind: "sentence", index: 0 });
  if (!selected.ok) throw new Error("Invalid fixture");
  const repo = backend.takeLibrary(false).takes;
  const make = (mode: TakeMode = TakeMode.fullRun, revision = document.revision) => TakeDetail.make({
    scriptID: script.id, revision, mode, startedAt: new Date(), duration: 5,
    tokenTexts: document.tokens.map(t => t.text),
    statuses: document.tokens.map(() => TokenStatus.pending),
    outcomes: ["missed", "hintedInitial", "unclear", "missed", "clean"],
    visibility: document.tokens.map(() => "shown"), tokenTimes: document.tokens.map(() => undefined),
    heardWords: [], extraWords: [], events: [], hints: [],
  });
  const a = make(), b = make(TakeMode.drill({ lowerBound: 1, upperBound: 3 }, 2)), c = make(), old = make(TakeMode.fullRun, "old");
  for (const take of [a, b, c, old]) await repo.save(take, ReportBuilder.report(take, document), undefined);
  await repo.delete(c.id);
  expect(await drillTroubleWords(backend, script, selected.value, false)).toEqual({ ok: true, value: [
    { index: 0, text: "Good", missed: 1, hinted: 0 },
    { index: 1, text: "morning", missed: 0, hinted: 2 },
  ] });
  expect(await drillTroubleWords(backend, script, selected.value, true)).toEqual({ ok: true, value: [] });
});

test("a part's size is counted in words, or in characters for Mandarin", () => {
  const english = new ScriptDocument("Good morning, judges. Today I want to talk.", "en");
  expect(drillSize(english, { lowerBound: 0, upperBound: 3 })).toBe("3 words");
  const mandarin = new ScriptDocument("大家早上好。今天我想谈谈塑料。", "zh");
  const all = { lowerBound: 0, upperBound: mandarin.tokens.length };
  expect(drillSize(mandarin, all)).toBe("13 characters");
});
