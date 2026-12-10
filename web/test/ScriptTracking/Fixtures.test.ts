import { existsSync, readdirSync, readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { describe, expect, test } from "vitest";
import { ScriptDocument, ScriptLanguage, Strictness } from "../../src/ScriptModel/index.ts";
import { setChineseWordSegmenter } from "../../src/ScriptModel/WordTokenizer.ts";
import { ExtraWord, HeardWord, ScriptTrackers, TokenStatus, TrackerEvent, type TrackingSnapshot, type TranscriptEvent } from "../../src/ScriptTracking/index.ts";
import { asArray, asBool, asInt, asNumber, asObject, asString, decodeRawValue, type JSONValue, optionalField, requiredField } from "../../src/Support/JSONCoding.ts";
import { isIdeographic } from "../../src/Support/Text.ts";

const fixtureRoot = new URL("../../fixtures/", import.meta.url);
const trackingRoot = new URL("tracking/", fixtureRoot);
const publicFixtures = new Set([
  "en-clean.json", "en-slips.json", "ms-clean.json", "ms-slips.json", "zh-clean.json", "zh-slips.json",
  ...(existsSync(trackingRoot) ? readdirSync(trackingRoot).filter((file) => file.endsWith(".json")) : []),
]);
const fixtureNames = [...[...publicFixtures].map((file) => `tracking/${file}`), "private/tracking-tear-the-paper.json"];

function readFixture(file: string): unknown {
  return JSON.parse(readFileSync(new URL(file, fixtureRoot), "utf8"));
}

type Timing = "timed" | "untimed";
type Cursors = Pick<TrackingSnapshot, "cursor" | "liveCursor" | "confirmedCursor">;
type Step = Cursors & { trackerEvents: TrackerEvent[] };

function decodeEvent(value: JSONValue, path: string): TranscriptEvent {
  const object = asObject(value, path);
  const kind = requiredField(object, "kind", (raw, key) => decodeRawValue<TranscriptEvent["kind"]>(raw, ["volatile", "final", "audioLevel", "ended"], key), path);
  const at = requiredField(object, "at", asNumber, path);
  switch (kind) {
    case "volatile":
    case "final": return { kind, words: requiredField(object, "words", arrayOf(HeardWord.decode), path), at };
    case "audioLevel": return { kind, level: requiredField(object, "level", asNumber, path), at };
    case "ended": return { kind, at };
  }
}

function arrayOf<T>(decode: (value: JSONValue, path: string) => T): (value: JSONValue, path: string) => T[] {
  return (value, path) => asArray(value, path).map((item, index) => decode(item, `${path}.${index}`));
}

function cursors({ cursor, liveCursor, confirmedCursor }: Cursors): Cursors {
  return { cursor, liveCursor, confirmedCursor };
}

function decodeCursors(value: JSONValue, path: string): Cursors {
  const object = asObject(value, path);
  return {
    cursor: requiredField(object, "cursor", asInt, path),
    liveCursor: requiredField(object, "liveCursor", asInt, path),
    confirmedCursor: requiredField(object, "confirmedCursor", asInt, path),
  };
}

function decodeStep(value: JSONValue, path: string): Step {
  const object = asObject(value, path);
  return { ...decodeCursors(value, path), trackerEvents: requiredField(object, "trackerEvents", arrayOf(TrackerEvent.decode), path) };
}

function decodeSnapshot(value: JSONValue, path: string): TrackingSnapshot {
  const object = asObject(value, path);
  return {
    ...decodeCursors(value, path),
    statuses: requiredField(object, "statuses", arrayOf(TokenStatus.decode), path),
    committedStatuses: requiredField(object, "committedStatuses", arrayOf(TokenStatus.decode), path),
    confirmedEnd: optionalField(object, "confirmedEnd", asNumber, path),
    tokenTimes: requiredField(object, "tokenTimes", arrayOf((item, key) => item === null ? undefined : asNumber(item, key)), path),
    lastProgressAt: optionalField(object, "lastProgressAt", asNumber, path),
    extraWords: requiredField(object, "extraWords", arrayOf(ExtraWord.decode), path),
    events: requiredField(object, "events", arrayOf(TrackerEvent.decode), path),
  };
}

function forTiming(event: TranscriptEvent, timing: Timing): TranscriptEvent {
  if (timing === "timed" || (event.kind !== "final" && event.kind !== "volatile")) return event;
  return { ...event, words: event.words.map(({ text, confidence }) => HeardWord.make(text, undefined, undefined, confidence)) };
}

type FixtureDocument = { tokens: { text: string }[] };

/** Plays back recorded Chinese word boundaries: each Han run is split into the recording's next tokens. */
function recordedSegmenter(document: FixtureDocument): (run: string) => string[] {
  const queue = document.tokens.map((token) => token.text).filter((text) => [...text].every((char) => isIdeographic(char)));
  return (run) => {
    const pieces: string[] = [];
    let joined = "";
    while (joined.length < run.length && queue.length > 0 && run.startsWith(joined + queue[0]!)) {
      const next = queue.shift()!;
      pieces.push(next);
      joined += next;
    }
    return joined === run ? pieces : [...run];
  };
}

/** The recorded document: its Chinese word boundaries and its content words (the tagger's, in English), so the
 *  comparison isolates the trackers. How far the engine's own word choices agree is measured in
 *  test/ScriptModel/ContentWordAgreement.test.ts. */
function makeDocument(script: string, language: ScriptLanguage, contentWords: boolean[]): ScriptDocument {
  let document: ScriptDocument;
  if (language === "zh") {
    const model = readFixture("script-model.json") as { documents: { body: string; document: FixtureDocument }[] };
    const recorded = model.documents.find((entry) => entry.body === script);
    if (recorded === undefined) throw new Error("No matching recorded document for the Mandarin tracking fixture");
    setChineseWordSegmenter(recordedSegmenter(recorded.document));
    try {
      document = new ScriptDocument(script, language);
    } finally {
      setChineseWordSegmenter(undefined);
    }
  } else {
    document = new ScriptDocument(script, language);
  }
  expect(document.tokens.length, "token count matches the recording's").toBe(contentWords.length);
  document.tokens.forEach((token, index) => {
    (token as { isContentWord: boolean }).isContentWord = contentWords[index] as boolean;
  });
  return document;
}

function expectCursors(actual: Cursors, expected: Cursors, where: string): void {
  for (const key of ["cursor", "liveCursor", "confirmedCursor"] as const) {
    expect(actual[key], `${where} ${key}: first differing token index ${Math.min(actual[key], expected[key])}`).toBe(expected[key]);
  }
}

function expectSnapshot(actual: TrackingSnapshot, expected: TrackingSnapshot, where: string): void {
  expectCursors(actual, expected, where);
  for (const key of ["committedStatuses", "statuses", "tokenTimes"] as const) {
    const first = actual[key].findIndex((value, index) => !isDeepStrictEqual(value, expected[key][index]));
    const token = first < 0 ? Math.min(actual[key].length, expected[key].length) : first;
    expect(actual[key], `${where} ${key}, token index ${token}`).toStrictEqual(expected[key]);
  }
  expect(actual, where).toStrictEqual(expected);
}

for (const file of fixtureNames) {
  if (!existsSync(new URL(file, fixtureRoot))) {
    test.skip(`${file} (fixture not present)`, () => {});
    continue;
  }

  describe(file, () => {
    const fixture = asObject(readFixture(file), file);
    const language = requiredField(fixture, "language", (value, key) => decodeRawValue(value, ScriptLanguage.allCases, key), file);
    const script = requiredField(fixture, "script", asString, file);
    const contentWords = requiredField(fixture, "contentWords", arrayOf((value, key) => asBool(value, key)), file);
    const events = requiredField(fixture, "events", arrayOf(decodeEvent), file);
    const runs = requiredField(fixture, "runs", asArray, file);
    for (const [index, raw] of runs.entries()) {
      const path = `${file}.runs.${index}`;
      const run = asObject(raw, path);
      const strictness = requiredField(run, "strictness", (value, key) => decodeRawValue(value, Strictness.allCases, key), path);
      const timing = requiredField(run, "timing", (value, key) => decodeRawValue<Timing>(value, ["timed", "untimed"], key), path);
      test(`${strictness}/${timing}`, () => {
        const where = `${file} ${strictness}/${timing}`;
        const steps = file.startsWith("private/")
          ? optionalField(run, "steps", arrayOf(decodeStep), path)
          : requiredField(run, "steps", arrayOf(decodeStep), path);
        if (steps !== undefined) expect(steps.length, `${where} step count`).toBe(events.length);
        const recorded = requiredField(run, "final", decodeSnapshot, path);
        // The engine departs from the recorded run on purpose here: a filler word the script itself says ("So I built…")
        // is the student's speech, not a filler (MeaningTracker.consume).
        const said = new Set(script.toLowerCase().match(/\p{L}+/gu) ?? []);
        const expected = strictness === "meaning"
          ? { ...recorded, extraWords: recorded.extraWords.filter((extra) => !(extra.isFiller && said.has(extra.word.text.toLowerCase()))) }
          : recorded;
        const tracker = ScriptTrackers.make(makeDocument(script, language, contentWords), strictness);
        for (const [index, event] of events.entries()) {
          const trackerEvents = tracker.ingest(forTiming(event, timing));
          if (steps === undefined) continue;
          const expectedStep = steps[index]!;
          const snapshot = cursors(tracker.snapshot);
          const step = `${where} step ${index + 1} (${event.kind}, at ${event.at})`;
          expectCursors(snapshot, expectedStep, step);
          expect(trackerEvents, `${step} tracker events at token ${snapshot.cursor}`).toStrictEqual(expectedStep.trackerEvents);
        }
        expectSnapshot(tracker.snapshot, expected, `${where} final after ${events.length} events`);
      }, 25_000);
    }
  });
}
