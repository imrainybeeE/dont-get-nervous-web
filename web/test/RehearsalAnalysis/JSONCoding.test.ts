import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  FadeSettings, FadeStyle, HintLevel, HintRecord, HintSettings, MasterySnapshot, MissPolicy, TokenMastery, TokenOutcome, Visibility,
} from "../../src/Memorise/index.ts";
import {
  DrillPass, ParagraphStats, Pause, PersistentTrouble, TakeDetail, TakeMode, TakeReport, TrendBuilder, TrendChange,
  TrendPoint, TrendReport, TroubleSpot,
} from "../../src/RehearsalAnalysis/index.ts";
import { ScriptDocument } from "../../src/ScriptModel/index.ts";
import { asArray, asObject, asString, decodeData, decodeJSONBytes, requiredField, type JSONValue } from "../../src/Support/JSONCoding.ts";
import { range } from "../../src/Support/Range.ts";

const takeID = "A1ABDFD2-EB55-4D2E-9C63-676083661946";
const scriptID = "D3B8DB03-183C-4082-9596-FAEBD608B2EC";
const epoch = new Date("2001-01-01T00:00:00Z");
const fade = { style: "keyWordsLast", cleanRoundsToInitial: 2, cleanRoundsToHidden: 4, onMiss: "stepBack", keepSentenceStarts: true };
const freshToken = { cleanStreak: 0, cleanTotal: 0, missTotal: 0, hintTotal: 0 };
const mastered = { cleanStreak: 2, cleanTotal: 3, missTotal: 1, hintTotal: 1, lastOutcome: "clean" };
const mastery = { revision: "test-revision", tokens: [mastered, freshToken], rounds: 5 };
const hint = { tokenIndex: 1, level: 2, at: 0.5, manual: false };
const settings = { enabled: false, initialDelay: 2.5, fullDelay: 3.25, sentenceEndMultiplier: 2 };
const drillMode = { drill: { tokens: [1, 3], cleanPassesNeeded: 2 } };
const drillPass = { start: 0, end: 2.5, clean: true };
const detail = {
  id: takeID, scriptID, revision: "test-revision", mode: drillMode, startedAt: 0, duration: 3.5,
  statuses: [{ correct: {} }, { substituted: { heard: "word" } }, { pending: {} }] as JSONValue[],
  visibility: ["hidden", "initial", "shown"], outcomes: ["clean", "missed", "notReached"], tokenTimes: [0, 1.25, null],
  heardWords: [{ text: "nice", start: 0, end: 0.3, confidence: 0.9 }, { text: "word", start: 1.25, end: 1.5 }] as JSONValue[],
  extraWords: [{ word: { text: "um" }, isFiller: true }],
  events: [{ restart: { fromToken: 2, toToken: 1, at: 2 } }, { skip: { tokens: [1, 2], at: 3 } }, { reachedEnd: { at: 3.5 } }] as JSONValue[],
  hints: [hint], drillPasses: [drillPass], audioFileName: "take.wav",
};
const paragraph = { paragraph: 0, duration: 3, pace: 40, errors: 1, hints: 0, restarts: 1 };
const troubleSpot = { sentence: 1, score: 5, missedWords: 1, hints: 0, restarts: 1 };
const pause = { afterToken: 0, seconds: 3.5, atSentenceEnd: true };
const report = {
  fromMemory: 0.5, accuracy: 0.75, reached: 1, duration: 3, pace: 40, targetDelta: -1,
  paragraphs: [paragraph], troubleSpots: [troubleSpot], restarts: 1, skips: 0, hintsUsed: 0, fillers: { um: 2 }, longPauses: [pause],
};
const trendPoint = { takeID, date: 0, fromMemory: 0.5, accuracy: 0.75, duration: 3, pace: 40 };
const persistent = { sentence: 1, takes: 2, totalScore: 8 };
const trendChange = { fromMemory: 0.25, accuracy: 0.5, duration: -1, pace: 5 };
const trend = { points: [trendPoint], persistentTrouble: [persistent], bestFromMemory: 0.5, change: trendChange };

describe("JSON coding contracts", () => {
  test("Visibility", () => {
    for (const value of ["shown", "initial", "hidden"]) expect(Visibility.encode(Visibility.decode(value))).toBe(value);
  });

  test("FadeStyle", () => {
    for (const value of ["firstLettersThenBlank", "wordsVanish", "keyWordsLast", "wholeLines"]) {
      expect(FadeStyle.encode(FadeStyle.decode(value))).toBe(value);
    }
  });

  test("MissPolicy", () => {
    for (const value of ["showAgain", "stepBack"]) expect(MissPolicy.encode(MissPolicy.decode(value))).toBe(value);
  });

  test("FadeSettings", () => {
    expect(FadeSettings.encode(FadeSettings.decode(fade))).toEqual(fade);
    expect(() => FadeSettings.decode({ style: "wordsVanish" })).toThrow("cleanRoundsToInitial");
  });

  test("TokenOutcome", () => {
    for (const value of ["clean", "hintedInitial", "hintedFull", "missed", "unclear", "notReached"]) {
      expect(TokenOutcome.encode(TokenOutcome.decode(value))).toBe(value);
    }
  });

  test("TokenMastery", () => {
    expect(TokenMastery.encode(TokenMastery.decode(mastered))).toEqual(mastered);
    expect(TokenMastery.encode(TokenMastery.decode(freshToken))).toEqual(freshToken);
    expect(TokenMastery.encode(TokenMastery.decode({ ...freshToken, lastOutcome: null }))).toEqual(freshToken);
  });

  test("MasterySnapshot", () => {
    expect(MasterySnapshot.encode(MasterySnapshot.decode(mastery))).toEqual(mastery);
    expect(() => MasterySnapshot.decode({ revision: "revision", tokens: [] })).toThrow("rounds");
  });

  test("HintLevel", () => {
    for (const value of [1, 2]) expect(HintLevel.encode(HintLevel.decode(value))).toBe(value);
    expect(() => HintLevel.decode("full")).toThrow();
  });

  test("HintRecord", () => {
    expect(HintRecord.encode(HintRecord.decode(hint))).toEqual(hint);
  });

  test("HintSettings", () => {
    expect(HintSettings.encode(HintSettings.decode(settings))).toEqual(settings);
    expect(() => HintSettings.decode({ ...settings, fullDelay: null })).toThrow("fullDelay");
  });

  test("TakeMode", () => {
    const fullRun = { fullRun: {} };
    const timed = { timed: { target: 6.25 } };
    expect(TakeMode.decode(fullRun)).toEqual({ kind: "fullRun" });
    expect(TakeMode.decode(drillMode)).toEqual({ kind: "drill", tokens: range(1, 3), cleanPassesNeeded: 2 });
    expect(TakeMode.decode(timed)).toEqual({ kind: "timed", target: 6.25 });
    for (const value of [fullRun, drillMode, timed]) expect(TakeMode.encode(TakeMode.decode(value))).toEqual(value);
    expect(TakeMode.encode(TakeMode.decode({ fullRun: { extra: null }, unknownCase: {} }))).toEqual(fullRun);
    expect(TakeMode.encode(TakeMode.decode({ drill: { ...drillMode.drill, tokens: [1, 3, null] } }))).toEqual(drillMode);
    expect(() => TakeMode.decode({ fullRun: {}, timed: { target: 5 } })).toThrow();
    // A Blackout run says so; a run saved before Blackout was marked reads as an ordinary one.
    const blackout = { fullRun: { blackout: true } };
    expect(TakeMode.decode(blackout)).toEqual({ kind: "fullRun", blackout: true });
    expect(TakeMode.encode(TakeMode.decode(blackout))).toEqual(blackout);
    expect(TakeMode.decode({ fullRun: { blackout: false } })).toEqual({ kind: "fullRun" });
    // So does a Blackout run against a target time.
    const timedBlackout = { timed: { target: 90, blackout: true } };
    expect(TakeMode.decode(timedBlackout)).toEqual({ kind: "timed", target: 90, blackout: true });
    expect(TakeMode.encode(TakeMode.decode(timedBlackout))).toEqual(timedBlackout);
    expect(TakeMode.isBlackout(TakeMode.decode(timedBlackout))).toBe(true);
    expect(TakeMode.isBlackout(TakeMode.decode(timed))).toBe(false);
  });

  test("DrillPass", () => {
    expect(DrillPass.encode(DrillPass.decode(drillPass))).toEqual(drillPass);
  });

  test("drill mode owns its input range", () => {
    const tokens = { lowerBound: 0, upperBound: 2 };
    const mode = TakeMode.drill(tokens, 2);
    tokens.upperBound = 1;
    expect(TakeMode.encode(mode)).toEqual({ drill: { tokens: [0, 2], cleanPassesNeeded: 2 } });
  });

  test("TakeDetail", () => {
    const value = TakeDetail.decode(detail);
    expect(value.startedAt).toEqual(epoch);
    expect(value.tokenTimes).toStrictEqual([0, 1.25, undefined]);
    expect(TakeDetail.encode(value)).toEqual(detail);
    const { audioFileName, drillPasses, ...withoutDefaults } = detail;
    expect(TakeDetail.encode(TakeDetail.decode({ ...withoutDefaults, drillPasses, audioFileName: null })))
      .toEqual({ ...withoutDefaults, drillPasses });
    expect(() => TakeDetail.decode(withoutDefaults)).toThrow("drillPasses");
    expect(TakeDetail.encode(TakeDetail.decode({ ...detail, id: takeID.toLowerCase(), scriptID: scriptID.toLowerCase() }))).toEqual(detail);
    expect(TakeDetail.encode(TakeDetail.decode({
      ...detail, statuses: [{ correct: {}, unknownCase: {} }], events: [{ skip: { tokens: [1, 2, null], at: 3 }, unknownCase: {} }],
    }))).toEqual({ ...detail, statuses: [{ correct: {} }], events: [{ skip: { tokens: [1, 2], at: 3 } }] });
  });

  test("ParagraphStats", () => {
    expect(ParagraphStats.encode(ParagraphStats.decode(paragraph))).toEqual(paragraph);
    const { duration, pace, ...withoutOptionals } = paragraph;
    expect(ParagraphStats.encode(ParagraphStats.decode({ ...withoutOptionals, duration: null, pace: null })))
      .toEqual(withoutOptionals);
  });

  test("TroubleSpot", () => {
    expect(TroubleSpot.encode(TroubleSpot.decode(troubleSpot))).toEqual(troubleSpot);
  });

  test("Pause", () => {
    expect(Pause.encode(Pause.decode(pause))).toEqual(pause);
  });

  test("TakeReport", () => {
    expect(TakeReport.encode(TakeReport.decode(report))).toEqual(report);
    const { pace, targetDelta, ...withoutOptionals } = report;
    expect(TakeReport.encode(TakeReport.decode({ ...withoutOptionals, pace: null, targetDelta: null }))).toEqual(withoutOptionals);
  });

  test("TrendPoint", () => {
    const value = TrendPoint.decode(trendPoint);
    expect(value.date).toEqual(epoch);
    expect(TrendPoint.id(value)).toBe(takeID);
    expect(TrendPoint.encode(value)).toEqual(trendPoint);
  });

  test("filler dictionary decoding keeps the first canonically equivalent key and value", () => {
    for (const [first, second] of [["é", "e\u0301"], ["e\u0301", "é"]] as const) {
      const decoded = TakeReport.decode({ ...report, fillers: { [first]: 2, [second]: 3 } });
      expect(decoded.fillers).toEqual({ [first]: 2 });
      expect(TakeReport.encode(decoded).fillers).toEqual({ [first]: 2 });
      expect(TakeReport.decode({ ...report, fillers: { [first]: 2, [second]: "bad" } }).fillers).toEqual({ [first]: 2 });
      expect(() => TakeReport.decode({ ...report, fillers: { [first]: "bad", [second]: 3 } })).toThrow();
    }
  });

  test("PersistentTrouble", () => {
    expect(PersistentTrouble.encode(PersistentTrouble.decode(persistent))).toEqual(persistent);
  });

  test("TrendChange", () => {
    expect(TrendChange.encode(TrendChange.decode(trendChange))).toEqual(trendChange);
    const { pace, ...withoutPace } = trendChange;
    expect(TrendChange.encode(TrendChange.decode({ ...withoutPace, pace: null }))).toEqual(withoutPace);
  });

  test("TrendReport", () => {
    expect(TrendReport.encode(TrendReport.decode(trend))).toEqual(trend);
    const empty = { points: [], persistentTrouble: [] };
    expect(TrendReport.encode(TrendReport.decode({ ...empty, bestFromMemory: null, change: null }))).toEqual(empty);
  });

  test("sub-millisecond wire dates survive cloning, re-encoding and trend sorting", () => {
    const document = new ScriptDocument("Hello judges.", "en");
    const first = { ...detail, revision: document.revision, mode: { fullRun: {} }, startedAt: 0.0001 };
    const second = { ...first, id: scriptID, startedAt: 0.0002 };
    const earlier = structuredClone(TakeDetail.decode(first));
    const later = structuredClone(TakeDetail.decode(second));
    expect(earlier.startedAt).toEqual(later.startedAt);
    expect(TakeDetail.encode(earlier)).toEqual(first);
    expect(TakeDetail.encode(later)).toEqual(second);
    const { points } = TrendBuilder.trend([later, earlier], document);
    expect(points.map(TrendPoint.id)).toEqual([takeID, scriptID]);
    expect(points.map((point) => TrendPoint.encode(point).date)).toEqual([first.startedAt, second.startedAt]);
    expect(TrendPoint.encode(structuredClone(TrendPoint.decode({ ...trendPoint, date: first.startedAt }))).date).toBe(first.startedAt);
    earlier.startedAt = new Date(epoch.getTime() + 1000);
    expect(TakeDetail.encode(earlier).startedAt).toBe(1);
  });
});

const fixture = new URL("../../fixtures/wire.json", import.meta.url);
test("Drive payloads re-encode to the same JSON values", () => {
  const roundTrips: Readonly<Record<string, (value: JSONValue) => JSONValue>> = {
    detailData: (value) => TakeDetail.encode(TakeDetail.decode(value)),
    reportData: (value) => TakeReport.encode(TakeReport.decode(value)),
    modeData: (value) => TakeMode.encode(TakeMode.decode(value)),
    masteryData: (value) => {
      const stored = asObject(value);
      // Storage V2 writes StoredMastery; V1 stored a bare MasterySnapshot.
      if (!Object.hasOwn(stored, "snapshot")) return MasterySnapshot.encode(MasterySnapshot.decode(stored));
      const snapshot = requiredField(stored, "snapshot", MasterySnapshot.decode);
      const tokenTexts = requiredField(stored, "tokenTexts", (items, path) => asArray(items, path).map((item) => asString(item, path)));
      return { snapshot: MasterySnapshot.encode(snapshot), tokenTexts };
    },
    fadeSettingsData: (value) => FadeSettings.encode(FadeSettings.decode(value)),
    hintSettingsData: (value) => HintSettings.encode(HintSettings.decode(value)),
  };
  const fixtureData = asObject(JSON.parse(readFileSync(fixture, "utf8")));
  const files = requiredField(fixtureData, "remoteFiles", asArray);
  const checked = new Set<string>();
  for (const file of files) {
    const { name, data } = asObject(file);
    if (data === undefined || data === null) continue; // Binary files (such as audio) have no JSON envelope.
    const envelope = asObject(typeof data === "string" ? JSON.parse(data) : data);
    if (envelope.payload === undefined || envelope.payload === null) continue;
    const payload = asObject(envelope.payload);
    for (const [key, roundTrip] of Object.entries(roundTrips)) {
      if (!Object.hasOwn(payload, key)) continue;
      const path = `${asString(name)}.${key}`;
      const original = decodeJSONBytes(decodeData(payload[key], path), path);
      expect(roundTrip(original), path).toEqual(original);
      checked.add(key);
    }
  }
  expect([...checked].sort()).toEqual(Object.keys(roundTrips).sort());
});
