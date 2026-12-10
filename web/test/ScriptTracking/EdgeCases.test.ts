// Edge cases the other tests do not reach.
import { describe, expect, test } from "vitest";
import { ScriptDocument } from "../../src/ScriptModel/index.ts";
import { FillerWords, ScriptTrackers, TokenStatus, TrackerEvent } from "../../src/ScriptTracking/index.ts";

describe("ScriptTracking edge cases", () => {
  test("substituted words compare canonically", () => {
    expect(TokenStatus.equals(TokenStatus.substituted("café"), TokenStatus.substituted("café"))).toBe(true);
    expect(TokenStatus.equals(TokenStatus.substituted("cafe"), TokenStatus.substituted("café"))).toBe(false);
  });

  test("the filler vocabulary is a value: changing a returned set changes nothing else", () => {
    const words = FillerWords.words("en");
    words.delete("um");
    expect(FillerWords.isFiller("um", "en")).toBe(true);
    expect(FillerWords.words("en").has("um")).toBe(true);
  });

  test("a timestamp that is not a number never closes a held-open sentence", () => {
    const tracker = ScriptTrackers.make(new ScriptDocument("Kucing besar makan ikan segar.", "ms"), "meaning");
    tracker.ingest({ kind: "final", words: ["kucing", "besar", "makan"].map((text) => ({ text })), at: 1 });
    const before = structuredClone(tracker.snapshot);
    expect(tracker.ingest({ kind: "audioLevel", level: 0, at: Number.NaN })).toEqual([]);
    expect(tracker.snapshot).toEqual(before);
  });

  test("decoding ignores unknown case keys", () => {
    expect(TokenStatus.decode({ correct: {}, future: {} })).toEqual(TokenStatus.correct);
    expect(TrackerEvent.decode({ reachedEnd: { at: 1 }, future: {} })).toEqual({ kind: "reachedEnd", at: 1 });
    expect(TrackerEvent.decode({ skip: { tokens: [0, 2, 3], at: 1 } })).toEqual({ kind: "skip", tokens: { lowerBound: 0, upperBound: 2 }, at: 1 });
    expect(() => TokenStatus.decode({ correct: {}, skipped: {} })).toThrow();
    expect(() => TrackerEvent.decode({ skip: { tokens: [2, 0], at: 1 } })).toThrow();
  });
});
