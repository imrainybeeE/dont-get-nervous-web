import { describe, expect, test } from "vitest";
import { HintLevel, HintScheduler, HintSettings, type Visibility } from "../../src/Memorise/index.ts";
import { ScriptDocument } from "../../src/ScriptModel/index.ts";

describe("HintScheduler", () => {
  // "Hello" "brave" "judges" | "We" "built" "a" "coach"; token 3 starts a sentence.
  const document = new ScriptDocument("Hello brave judges. We built a coach.", "en");
  const hidden = Array<Visibility>(7).fill("hidden");
  const scheduler = (settings = HintSettings.default) => new HintScheduler(document, settings);

  test("first letter then whole word after a pause", () => {
    const hints = scheduler();
    expect(hints.update(12.9, 1, 10, hidden)).toBeUndefined();
    const first = hints.update(13, 1, 10, hidden);
    expect(first).toEqual({ tokenIndex: 1, level: HintLevel.initial, at: 13, manual: false });
    expect(hints.update(15.9, 1, 10, hidden)).toBeUndefined();
    const full = hints.update(16, 1, 10, hidden);
    expect(full).toEqual({ tokenIndex: 1, level: HintLevel.full, at: 16, manual: false });
    expect(hints.update(60, 1, 10, hidden)).toBeUndefined();
    expect(hints.active).toEqual(full);
    expect(hints.records).toEqual([first, full]);
  });

  test("sentence starts wait longer", () => {
    const hints = scheduler();
    expect(hints.update(14.4, 3, 10, hidden)).toBeUndefined();
    expect(hints.update(14.5, 3, 10, hidden)?.level).toBe(HintLevel.initial);
    expect(hints.update(17.4, 3, 10, hidden)).toBeUndefined();
    expect(hints.update(17.5, 3, 10, hidden)?.level).toBe(HintLevel.full);
  });

  test("the word after a stage direction waits longer", () => {
    const document = new ScriptDocument("Hello brave judges. (Tear the paper.) We built a coach.", "en");
    const hints = new HintScheduler(document, HintSettings.default);
    const wait = HintSettings.default.initialDelay * HintScheduler.afterCueMultiplier;
    expect(hints.update(10 + wait - 0.1, 3, 10, hidden)).toBeUndefined();
    expect(hints.update(10 + wait, 3, 10, hidden)?.level).toBe(HintLevel.initial);
  });

  /** Meaning mode waits on the first content word after a direction ("takes"), not the function word before it. */
  test("meaning mode waits longer on the first content word after a stage direction", () => {
    const document = new ScriptDocument("Look at this. [Hold up a bottle] It takes many years to break down.", "en");
    const hints = new HintScheduler(document, HintSettings.default);
    const wait = HintSettings.default.initialDelay * HintScheduler.afterCueMultiplier;
    expect(hints.update(1, 0, 0, hidden)).toBeUndefined();
    expect(hints.update(10 + wait - 0.1, 4, 10, hidden)).toBeUndefined();
    expect(hints.update(10 + wait, 4, 10, hidden)?.level).toBe(HintLevel.initial);
  });

  /** Once "It" is said, the speaker is past the direction: "takes" waits the usual time. */
  test("the word after that waits the usual time", () => {
    const document = new ScriptDocument("Look at this. [Hold up a bottle] It takes many years to break down.", "en");
    const hints = new HintScheduler(document, HintSettings.default);
    expect(hints.update(1, 3, 0, hidden)).toBeUndefined();
    expect(hints.update(10 + HintSettings.default.initialDelay, 4, 10, hidden)?.level).toBe(HintLevel.initial);
  });

  test("copy preserves cue lookup after document changes", () => {
    const document = new ScriptDocument("Hello. [Pause] And judges listen.", "en");
    const hints = new HintScheduler(document, HintSettings.default);
    document.tokens[1]!.isContentWord = true;
    const copy = hints.copy();
    expect(hints.update(5, 2, 0, hidden)).toBeUndefined();
    expect(copy.update(5, 2, 0, hidden)).toBeUndefined();
    expect(copy.update(12, 2, 0, hidden)?.level).toBe(HintLevel.initial);
    expect(hints.records).toEqual([]);
  });

  test("no progress yet counts from the start of the take", () => {
    const hints = scheduler();
    expect(hints.update(4.4, 0, undefined, hidden)).toBeUndefined();
    expect(hints.update(4.5, 0, undefined, hidden)?.level).toBe(HintLevel.initial);
  });

  test("a word already showing its first letter goes straight to full", () => {
    const hints = scheduler();
    const visibility = [...hidden];
    visibility[1] = "initial";
    expect(hints.update(12.9, 1, 10, visibility)).toBeUndefined();
    expect(hints.update(13, 1, 10, visibility)?.level).toBe(HintLevel.full);
    expect(hints.update(60, 1, 10, visibility)).toBeUndefined();
  });

  test("shown words get no hint", () => {
    const hints = scheduler();
    const shown = Array<Visibility>(7).fill("shown");
    expect(hints.update(60, 1, 10, shown)).toBeUndefined();
    expect(hints.manualHint(60, 1, shown)).toBeUndefined();
    expect(hints.records).toHaveLength(0);
  });

  test("moving on clears the hint and starts a fresh period", () => {
    const hints = scheduler();
    hints.update(13, 1, 10, hidden);
    expect(hints.active?.tokenIndex).toBe(1);
    expect(hints.update(14, 2, 14, hidden)).toBeUndefined();
    expect(hints.active).toBeUndefined();
    expect(hints.update(17, 2, 14, hidden)?.level).toBe(HintLevel.initial);
    expect(hints.update(21, 1, 18, hidden)).toEqual({ tokenIndex: 1, level: HintLevel.initial, at: 21, manual: false });
  });

  test("manual hints step up immediately", () => {
    const hints = scheduler();
    expect(hints.manualHint(1, 4, hidden)).toEqual({ tokenIndex: 4, level: HintLevel.initial, at: 1, manual: true });
    expect(hints.manualHint(1.5, 4, hidden)).toEqual({ tokenIndex: 4, level: HintLevel.full, at: 1.5, manual: true });
    expect(hints.manualHint(2, 4, hidden)).toBeUndefined();
    expect(hints.update(60, 4, 0, hidden)).toBeUndefined();
  });

  test("auto full follows a manual first letter on the usual schedule", () => {
    const hints = scheduler();
    hints.manualHint(11, 1, hidden);
    expect(hints.update(15.9, 1, 10, hidden)).toBeUndefined();
    expect(hints.update(16, 1, 10, hidden)?.level).toBe(HintLevel.full);
  });

  test("disabled never fires but manual still works", () => {
    const hints = scheduler(HintSettings.make({ enabled: false }));
    expect(hints.update(600, 1, 0, hidden)).toBeUndefined();
    expect(hints.manualHint(600, 1, hidden)?.level).toBe(HintLevel.initial);
  });
});
