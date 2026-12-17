import { describe, expect, test, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { FadeSettings, HintSettings, MasterySnapshot } from "../../src/Memorise/index.ts";
import { LocalRehearsalCheckpointStore, ManualSessionClock, RehearsalSession } from "../../src/Rehearsal/index.ts";
import { TakeMode } from "../../src/RehearsalAnalysis/index.ts";
import { Script, ScriptDocument, type ScriptLanguage } from "../../src/ScriptModel/index.ts";
import { HeardWord, TokenStatus, type TranscriptEvent } from "../../src/ScriptTracking/index.ts";
import { Backend } from "../src/backend/Backend.ts";
import "../src/backend/services.ts";
import { buildDemoTranscript, DemoSpeechSource } from "../src/backend/DemoSpeechSource.ts";
import { sampleScripts } from "../src/backend/sampleScripts.ts";
import { demoSample, demoScenarios, scriptedDemoTake, type DemoScenario } from "../src/backend/demoTakes/index.ts";

const languages = ["en", "ms", "zh"] as const;

async function run(language: ScriptLanguage, scenario: DemoScenario, strictness: "verbatim" | "meaning" = "verbatim") {
  const script = { ...demoSample(language), strictness };
  const document = new ScriptDocument(script);
  const demo = scriptedDemoTake(script, scenario);
  const clock = new ManualSessionClock();
  const speech = new DemoSpeechSource(demo.options.demoEvents, { clock, manualPlayback: true });
  const session = new RehearsalSession({
    script, document, mode: TakeMode.fullRun,
    mastery: MasterySnapshot.fresh(document), fade: FadeSettings.default,
    hints: HintSettings.default, speech, contextualStrings: [],
    recordingFileName: undefined, checkpointStore: null, clock,
  });
  expect(demo.demo).toBe(true);
  expect(demo.options.demo).toBe(true);
  expect(demo.label).toContain("Demo");
  expect(speech.demo).toBe(true);
  await session.start();
  for (const event of demo.options.demoEvents) {
    clock.advance(event.at - clock.now);
    const delivered = speech.flushDueEvents();
    // AsyncStream resolves one next() promise per event. Let the pump drain the
    // delivered events without host timers or real elapsed time.
    for (let i = 0; i <= delivered; i++) await Promise.resolve();
    // The session already handles each transcript event; one explicit clock
    // tick at the end measures elapsed time without redundant view updates.
  }
  session.tick(clock.now);
  const result = await session.finish();
  expect(result.take.duration).toBeCloseTo(demo.duration, 9);
  expect(result.recordingSegments).toEqual([]);
  expect(result.take.audioFileName).toBeUndefined();
  return { document, demo, result };
}

describe.each(languages)("scripted demo %s", language => {
  test.each(demoScenarios)("%s follows the real tracker and repeats exactly", async scenario => {
    const { document, demo, result } = await run(language, scenario);
    const second = await run(language, scenario);
    const stable = ({ take, ...rest }: typeof result) => {
      const { id, scriptID, startedAt, ...detail } = take;
      return { take: detail, ...rest };
    };
    expect(second.demo).toEqual(demo);
    expect(stable(second.result)).toEqual(stable(result));
    const { take, report } = result;
    expect(take.heardWords).toEqual(demo.options.demoEvents.flatMap(event => event.kind === "final" ? event.words : []));
    const missed = scenario === "miss" ? [11] : scenario === "skip"
      ? document.tokens.filter(token => token.sentence === 1).map(token => token.index) : [];
    expect(take.outcomes).toEqual(document.tokens.map(token => missed.includes(token.index) ? "missed" : "clean"));
    expect(take.statuses.map(TokenStatus.isSaid)).toEqual(document.tokens.map(token => !missed.includes(token.index)));
    expect(report.restarts).toBe(scenario === "restart" ? 1 : 0);
    expect(report.skips).toBe(scenario === "skip" ? 1 : 0);
    if (scenario === "skip") {
      expect(take.events.filter(event => event.kind === "skip")).toEqual([
        { kind: "skip", tokens: document.sentences[1]!.tokenRange, at: expect.any(Number) },
      ]);
      expect(take.statuses.filter(status => status.kind === "skipped")).toHaveLength(missed.length);
    }
    if (scenario === "miss") expect(take.statuses[11]?.kind).toBe("substituted");
    if (scenario === "restart") {
      expect(take.events.filter(event => event.kind === "restart")).toEqual([
        { kind: "restart", fromToken: 12, toToken: 0, at: expect.any(Number) },
      ]);
    }
    expect(take.events.filter(event => event.kind === "reachedEnd")).toHaveLength(1);
    expect(report.longPauses).toHaveLength(scenario === "longPause" ? 1 : 0);
    if (scenario === "longPause") {
      expect(report.longPauses[0]).toMatchObject({ afterToken: 7, atSentenceEnd: false });
      expect(report.longPauses[0]!.seconds).toBeCloseTo(5, 9);
    }
  }, 30_000);

  test("clean sample also reaches the end in meaning mode", async () => {
    const { result } = await run(language, "clean", "meaning");
    expect(result.report.reached).toBe(1);
    expect(result.report.accuracy).toBe(1);
    expect(result.report.restarts).toBe(0);
    expect(result.report.skips).toBe(0);
  }, 30_000);
});

test("reject an edited or unrelated script rather than silently using stale demo indices", () => {
  const script = demoSample("en");
  expect(() => scriptedDemoTake({ ...script, body: script.body + " Extra." }, "miss")).toThrow(/unchanged public sample/);
});

test("manual playback preserves scaled timestamps and resumes after stopping", async () => {
  const clock = new ManualSessionClock();
  const speech = new DemoSpeechSource([
    { kind: "final", at: 1, words: [HeardWord.make("first", 0, 1)] },
    { kind: "final", at: 3, words: [HeardWord.make("second", 2, 3)] },
    { kind: "ended", at: 4 },
  ], { clock, speed: 2, manualPlayback: true });
  const request = { language: "en" as const, localeIdentifier: "en-SG", contextualStrings: [] };
  async function collect(stream: AsyncIterable<TranscriptEvent>) {
    const events: TranscriptEvent[] = [];
    for await (const event of stream) events.push(event);
    return events;
  }
  const first = collect(await speech.start(request));
  clock.advance(0.49);
  expect(speech.flushDueEvents()).toBe(0);
  clock.advance(0.01);
  expect(speech.flushDueEvents()).toBe(1);
  clock.advance(0.25);
  await speech.stop();
  expect(await first).toEqual([
    { kind: "final", at: 0.5, words: [HeardWord.make("first", 0, 0.5)] },
    { kind: "ended", at: 0.75 },
  ]);
  clock.advance(30);
  const second = collect(await speech.start(request));
  clock.advance(0.75);
  expect(speech.flushDueEvents()).toBe(1);
  clock.advance(0.5);
  expect(speech.flushDueEvents()).toBe(1);
  expect(await second).toEqual([
    { kind: "final", at: 0.75, words: [HeardWord.make("second", 0.25, 0.75)] },
    { kind: "ended", at: 1.25 },
  ]);
});

test("demo provenance survives a mode toggle and cannot write ordinary takes or mastery", async () => {
  const indexedDB = new IDBFactory();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const backend = await Backend.open({ indexedDB });
  try {
    const { script } = await backend.scripts.create({
      title: "Isolation probe", body: "Good morning judges.", language: "en",
    });
    const masteryBefore = await backend.scripts.mastery(script.id);
    backend.setDemoMode(true);
    const session = await backend.createRehearsalSession(script.id, TakeMode.fullRun);
    await session.start();
    backend.setDemoMode(false);
    await vi.advanceTimersByTimeAsync(2000);
    const result = await session.finish();
    vi.useRealTimers();
    expect(result.report.accuracy).toBe(1);
    expect(result.recordingSegments).toEqual([]);
    expect(await new LocalRehearsalCheckpointStore(indexedDB).load()).toEqual([]);
    expect(await RehearsalSession.recoverInterruptedTakes(indexedDB)).toEqual([]);
    expect(await backend.takes.takes(script.id)).toEqual([]);
    const saved = await backend.saveRehearsal(result);
    expect(await backend.takeLibrary(true).takes.takes(script.id)).toEqual([saved]);
    expect((await backend.takeLibrary(true).scripts.mastery(script.id))?.rounds).toBe(1);
    const reopened = await Backend.open({ indexedDB });
    try {
      expect(reopened.takeLibrary(true).demo).toBe(true);
      expect(reopened.takeLibrary(true).takes.database.db.name).not.toBe(reopened.database.db.name);
      expect(await reopened.takeLibrary(true).takes.takes(script.id)).toEqual([saved]);
      expect(await reopened.saveRehearsal(result)).toEqual(saved);
      expect(await reopened.takes.takes(script.id)).toEqual([]);
      expect(await reopened.scripts.mastery(script.id)).toEqual(masteryBefore);
    } finally { reopened.close(); }
    expect.soft(await backend.takes.takes(script.id)).toEqual([]);
    expect.soft(await backend.scripts.mastery(script.id)).toEqual(masteryBefore);
  } finally {
    vi.useRealTimers();
    backend.close();
  }
}, 30_000);


test("device removal retires the demo library across facades and rejects stale results", async () => {
  const indexedDB = new IDBFactory();
  const backend = await Backend.open({ indexedDB });
  const other = await Backend.open({ indexedDB });
  try {
    const { script } = await backend.scripts.create({ title: "Demo", body: "Good morning." });
    const result = await (await backend.createRehearsalSession(script.id, TakeMode.fullRun, { demo: true })).finish();
    const saved = await other.saveRehearsal(result);
    expect(await other.takeLibrary(true).takes.detail(saved.id)).toBeDefined();
    expect(await other.takes.detail(saved.id)).toBeUndefined();
    await backend.signOutAndRemoveData();
    expect(other.deviceRemoved).toBe(true);
    await expect(other.saveRehearsal(result)).rejects.toThrow("closed");
    await expect(other.takeLibrary(true).takes.takes(script.id)).rejects.toThrow();
    const fresh = await Backend.open({ indexedDB });
    try {
      expect(await fresh.takeLibrary(true).scripts.all()).toEqual([]);
      expect(await fresh.takeLibrary(true).takes.takes(script.id)).toEqual([]);
      await expect(fresh.saveRehearsal(result)).rejects.toThrow("does not belong");
      expect(await fresh.takes.takes(script.id)).toEqual([]);
    } finally { fresh.close(); }
  } finally { other.close(); backend.close(); }
});

describe.each(languages)("workspace demo transcript %s", language => {
  test("no word of the bundled sample is ever shown wrong, number phrases included", async () => {
    const sample = sampleScripts.find(each => each.language === language)!;
    const script = Script.make({ title: sample.title, body: sample.body, language, strictness: "verbatim" });
    const document = new ScriptDocument(script);
    const events = buildDemoTranscript(script);
    const clock = new ManualSessionClock();
    const speech = new DemoSpeechSource(events, { clock, manualPlayback: true });
    const session = new RehearsalSession({
      script, document, mode: TakeMode.fullRun, mastery: MasterySnapshot.fresh(document), fade: FadeSettings.default,
      hints: HintSettings.default, speech, contextualStrings: [], recordingFileName: undefined, checkpointStore: null, clock,
    });
    await session.start();
    // Not only at the end: a word shown wrong for a moment flashes red on stage.
    const wrong = new Set<string>();
    const note = () => { for (const token of session.tokens) if (token.status.kind === "substituted" || token.status.kind === "skipped") wrong.add(document.tokens[token.index]?.text ?? ""); };
    for (const event of events) {
      clock.advance(event.at - clock.now);
      const delivered = speech.flushDueEvents();
      for (let i = 0; i <= delivered; i++) await Promise.resolve();
      note();
    }
    session.tick(clock.now);
    await session.finish();
    note();
    expect([...wrong]).toEqual([]);
  });
});

test("after a jump, the demo speaker says the new speech from now on instead of the rest of the old one", async () => {
  const clock = new ManualSessionClock();
  const speech = new DemoSpeechSource([
    { kind: "final", at: 0.5, words: [HeardWord.make("first", 0, 0.5)] },
    { kind: "final", at: 1, words: [HeardWord.make("second", 0.5, 1)] },
    { kind: "ended", at: 2 },
  ], { clock, manualPlayback: true });
  const events: TranscriptEvent[] = [];
  const done = (async () => { for await (const event of await speech.start({ language: "en", localeIdentifier: "en-SG", contextualStrings: [] })) events.push(event); })();
  clock.advance(0.5);
  expect(speech.flushDueEvents()).toBe(1);
  speech.followFrom([{ kind: "final", at: 0.25, words: [HeardWord.make("sixty", 0, 0.25)] }, { kind: "ended", at: 0.5 }]);
  clock.advance(0.5);
  expect(speech.flushDueEvents(), "the old speech's next word is gone").toBe(0);
  clock.advance(0.15);
  expect(speech.flushDueEvents()).toBe(1);
  clock.advance(0.25);
  expect(speech.flushDueEvents()).toBe(1);
  await done;
  expect(events.map(event => event.kind === "final" ? event.words.map(word => word.text).join(" ") : event.kind)).toEqual(["first", "sixty", "ended"]);
  expect(events[1]).toMatchObject({ at: 1.15, words: [{ start: 0.9, end: 1.15 }] });
});

test("in demo mode the coach reads the demo takes, so a demo take is in its history", async () => {
  const indexedDB = new IDBFactory();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const backend = await Backend.open({ indexedDB });
  try {
    const { script } = await backend.scripts.create({ title: "Coach probe", body: "Good morning judges.", language: "en" });
    const history = (agent: unknown) => (agent as { toolbox: { rehearsalHistory(limit: number): Promise<string> } }).toolbox.rehearsalHistory(5);
    backend.setDemoMode(true);
    const before = await history(backend.createCoachAgent(script));
    const session = await backend.createRehearsalSession(script.id, TakeMode.fullRun);
    await session.start();
    await vi.advanceTimersByTimeAsync(2000);
    vi.useRealTimers();
    await backend.saveRehearsal(await session.finish());
    const after = await history(backend.createCoachAgent(script));
    expect(after).not.toBe(before);
    backend.setDemoMode(false);
    expect(await history(backend.createCoachAgent(script))).toBe(before);
  } finally { vi.useRealTimers(); backend.close(); }
});
