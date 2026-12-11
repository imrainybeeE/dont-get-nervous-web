import { expect, test } from "vitest";
import { FadeSettings, HintSettings, MasterySnapshot } from "../../src/Memorise/index.ts";
import { ManualSessionClock, RehearsalSession } from "../../src/Rehearsal/index.ts";
import { ReportBuilder, TakeMode, TrendBuilder, type TakeReport } from "../../src/RehearsalAnalysis/index.ts";
import { HeardWord } from "../../src/ScriptTracking/index.ts";
import { ScriptDocument, type ScriptLanguage } from "../../src/ScriptModel/index.ts";
import { demoSample, scriptedDemoTake, type DemoScenario } from "../src/backend/demoTakes/index.ts";
import { DemoSpeechSource } from "../src/backend/DemoSpeechSource.ts";
import { buildReport, buildTrends, speechOf, wordKind, type SpeechParagraph } from "../src/data/report.ts";

const visible = (report: TakeReport) => ({ ...report, troubleSpots: report.troubleSpots.map(({ score, ...spot }) => spot) });

async function run(language: ScriptLanguage, scenario: DemoScenario, strictness: "meaning" | "verbatim" = "verbatim") {
  const script = { ...demoSample(language), strictness };
  const document = new ScriptDocument(script);
  const demo = scriptedDemoTake(script, scenario);
  const clock = new ManualSessionClock();
  const speech = new DemoSpeechSource(demo.options.demoEvents, { clock, manualPlayback: true });
  const session = new RehearsalSession({
    script, document, mode: TakeMode.timed(60), mastery: MasterySnapshot.fresh(document),
    fade: FadeSettings.default, hints: HintSettings.default, speech, contextualStrings: [],
    recordingFileName: undefined, checkpointStore: null, clock,
  });
  await session.start();
  for (const event of demo.options.demoEvents) {
    clock.advance(event.at - clock.now);
    const delivered = speech.flushDueEvents();
    for (let i = 0; i <= delivered; i++) await Promise.resolve();
  }
  session.tick(clock.now);
  const result = await session.finish();
  return { script, document, demo, ...result };
}

test.each(["en", "ms", "zh"] as const)("report matches the real %s demo evidence and links", async language => {
  for (const scenario of ["clean", "miss", "skip", "longPause", "restart"] as const) {
    const { document, demo, take, report } = await run(language, scenario);
    const evidence = buildReport(take, document, { demo: demo.demo });
    expect(evidence.demo).toBe(true);
    expect(evidence.report).toEqual(visible(report));
    expect(evidence.report).toEqual(visible(ReportBuilder.report(take, document)));
    expect(evidence.report.targetDelta).toBeCloseTo(take.duration - 60);
    expect(evidence.paceUnit).toBe(language === "zh" ? "charactersPerMinute" : "wordsPerMinute");
    expect(evidence.troublePositions.map(p => p.sentence)).toEqual(report.troubleSpots.map(p => p.sentence));
    for (const position of evidence.troublePositions) {
      expect(position.tokenRange).toEqual(document.sentences[position.sentence]?.tokenRange);
      expect(position.text).toBe(document.textOfSentence(position.sentence));
    }
    if (scenario === "longPause") expect(evidence.report.longPauses[0]?.seconds).toBeCloseTo(5);
    const memory = evidence.memoryWords!;
    expect(memory.total > 0 ? memory.said / memory.total : 0).toBe(report.fromMemory);
    // Mandarin counts characters, like its pace; a word of several characters counts each one.
    expect(memory.unit).toBe(language === "zh" ? "characters" : undefined);
    if (language === "zh") expect(memory.total).toBe(document.tokens.reduce((sum, token) => sum + Math.max(1, token.text.match(/\p{Script=Han}/gu)?.length ?? 0), 0));
  }
});

test("meaning-mode counts and edited-script reports preserve evidence", async () => {
  const { script, document, take, report } = await run("en", "clean", "meaning");
  const evidence = buildReport(take, document);
  expect(evidence.report).toEqual(visible(report));
  const hidden = { ...take, visibility: take.visibility.map(() => "hidden" as const),
    extraWords: [{ word: HeardWord.make("um"), isFiller: true }, { word: HeardWord.make("Um"), isFiller: true }] };
  const memory = buildReport(hidden, document);
  expect(memory.memoryWords!.said / memory.memoryWords!.total).toBe(memory.report.fromMemory);
  expect(memory.memoryWords!.hidden).toBe(memory.memoryWords!.total);
  // A take read with the script on screen still counts the words said, not "0 from memory".
  if (take.visibility.every(v => v === "shown")) {
    expect(evidence.memoryWords).toMatchObject({ said: 0, hidden: 0 });
    expect(evidence.memoryWords!.spoken).toBeGreaterThan(0);
  }
  expect(memory.report.fillers).toEqual({ um: 2 });
  const edited = new ScriptDocument({ ...script, body: "Different speech." });
  expect(buildReport(take, edited, { savedReport: report })).toMatchObject({
    matchesScript: false, report: visible(report), troublePositions: [], memoryWords: undefined, paceUnit: undefined,
  });
});

test("three takes give chronological trends and recurring trouble, excluding other tabs, revisions and drills", async () => {
  const { script, document, take } = await run("en", "miss");
  const takes = [0, 1, 2].map(i => ({
    ...take, id: crypto.randomUUID().toUpperCase(), startedAt: new Date(1000 * (i + 1)), startedAtReferenceSeconds: undefined,
  }));
  const trend = buildTrends([...takes].reverse().concat([
    { ...takes[0]!, scriptID: crypto.randomUUID().toUpperCase() },
    { ...takes[0]!, revision: new ScriptDocument("Other speech.", "en").revision },
    { ...takes[0]!, mode: TakeMode.drill({ lowerBound: 0, upperBound: 2 }, 1) },
  ]), document, script.id);
  const expected = TrendBuilder.trend(takes, document);
  expect(trend.trend).toEqual({ ...expected, persistentTrouble: expected.persistentTrouble.map(({ totalScore, ...spot }) => spot) });
  expect(trend.trend.points.map(point => point.takeID)).toEqual(takes.map(t => t.id));
  expect(trend.trend.persistentTrouble[0]?.takes).toBe(3);
  expect(trend.troublePositions[0]?.sentence).toBe(trend.trend.persistentTrouble[0]?.sentence);
  expect(buildTrends(takes.slice(0, 1), document, script.id).trend.change).toBeUndefined();
});

const textOf = (paragraph: SpeechParagraph) => paragraph.runs.flatMap(run => run.pieces.map(piece => piece.text)).join("");
const tokensOf = (speech: readonly SpeechParagraph[]) => speech.flatMap(paragraph => paragraph.runs.flatMap(run =>
  run.pieces.flatMap(piece => piece.token === undefined ? [] : [{ token: piece.token, kind: run.kind }])));

test.each(["en", "ms", "zh"] as const)("the %s take's words keep the script's text, and each word is marked by how it went", async language => {
  const { document, take } = await run(language, "miss");
  const aligned = { ...take, visibility: take.visibility.map((v, i) => i % 3 ? v : "hidden" as const) };
  const speech = speechOf(aligned, document, true);
  expect(speech.map(textOf)).toEqual(document.paragraphs.map(p => document.textOfParagraph(p.index).trimEnd()));
  expect(tokensOf(speech)).toEqual(document.tokens.map(t => ({ token: t.index, kind: wordKind(aligned, t.index) })));
  expect(speech.flatMap(p => p.heading ? [p.heading] : [])).toEqual(document.sections.flatMap(s => s.title === undefined ? [] : [s.title]));
  const kinds = new Set(tokensOf(speech).map(item => item.kind));
  expect(kinds.has("missed") && kinds.has("memory") && kinds.has("read")).toBe(true);
  // A highlight covers its word only; a gap between two words that went the same way joins them.
  for (const run of speech.flatMap(p => p.runs)) {
    if (run.kind === "missed" || run.kind === "hinted") expect(run.pieces.at(-1)?.token).toBeDefined();
    if (run.kind === undefined) expect(run.pieces.every(piece => piece.token === undefined)).toBe(true);
  }
});

test("the word view's from-memory words add up to the headline's count, whatever was peeked at", async () => {
  const { document, take } = await run("en", "miss");
  const peeked = { ...take, visibility: take.visibility.map(() => "hidden" as const),
    outcomes: take.outcomes.map((outcome, i) => i === 1 ? "hintedInitial" as const : i === 2 ? "hintedFull" as const : outcome) };
  const memory = tokensOf(speechOf(peeked, document, true)).filter(item => item.kind === "memory").length;
  expect(memory).toBe(buildReport(peeked, document).memoryWords!.said);
});

test("a drill's words are its part only; an edited script's take shows the words it recorded", async () => {
  const { document, take } = await run("en", "miss");
  const part = document.sentences[1]!.tokenRange;
  const drill = speechOf({ ...take, mode: TakeMode.drill(part, 3) }, document, true);
  expect(tokensOf(drill).map(item => item.token)).toEqual(Array.from({ length: part.upperBound - part.lowerBound }, (_, i) => part.lowerBound + i));
  expect(drill.map(textOf).join(" ")).toBe(document.textOfSentence(1).trim());
  expect(drill.every(p => p.heading === undefined)).toBe(true);
  expect(speechOf({ ...take, tokenTexts: ["Good", "morning"], outcomes: ["clean", "missed"], visibility: ["shown", "shown"] }, document, false))
    .toEqual([{ heading: undefined, runs: [{ kind: "read", pieces: [{ text: "Good", token: 0 }] }, { kind: undefined, pieces: [{ text: " " }] }, { kind: "missed", pieces: [{ text: "morning", token: 1 }] }] }]);
  expect(speechOf({ ...take, tokenTexts: undefined }, document, false)).toEqual([]);
});
