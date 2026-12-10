import { Script, type ScriptLanguage } from "../../../../src/ScriptModel/index.ts";
import type { TranscriptEvent } from "../../../../src/ScriptTracking/index.ts";
import { buildDemoTranscript, type DemoTranscriptOptions } from "../DemoSpeechSource.ts";
import { sampleScripts } from "../sampleScripts.ts";

export const demoScenarios = ["clean", "miss", "skip", "restart", "longPause"] as const;
export type DemoScenario = typeof demoScenarios[number];

export interface ScriptedDemoTake {
  readonly demo: true;
  readonly label: string;
  readonly language: ScriptLanguage;
  readonly scenario: DemoScenario;
  /** Pass these options directly to Backend.createRehearsalSession. */
  readonly options: { readonly demo: true; readonly demoEvents: readonly TranscriptEvent[] };
  readonly duration: number;
}

// The public samples have fixed word boundaries. Keep these indices explicit so a
// change to a sample fails the outcome tests instead of silently moving the error.
const variants = {
  en: { miss: { index: 11, replacement: "garden" }, number: { lowerBound: 21, upperBound: 24 }, restart: 12, pause: 8 },
  ms: { miss: { index: 11, replacement: "bunga" }, number: { lowerBound: 19, upperBound: 28 }, restart: 12, pause: 8 },
  zh: { miss: { index: 11, replacement: "花园" }, number: { lowerBound: 20, upperBound: 28 }, restart: 12, pause: 8 },
} satisfies Record<ScriptLanguage, { miss: NonNullable<DemoTranscriptOptions["swapWord"]>; number: { lowerBound: number; upperBound: number }; restart: number; pause: number }>;

/** Create the canonical verbatim demo script without touching a student's library. */
export function demoSample(language: ScriptLanguage): Script {
  const sample = sampleScripts.find(item => item.language === language);
  if (!sample) throw new Error("Unknown demo sample.");
  return Script.make({ ...sample, strictness: "verbatim" });
}

/** Deterministic speech, including word times. Does not write takes or mastery. */
export function scriptedDemoTake(script: Script, scenario: DemoScenario): ScriptedDemoTake {
  const sample = sampleScripts.find(item => item.language === script.language);
  if (!sample || script.body !== sample.body) throw new Error("Scripted demo requires the unchanged public sample.");
  const variant = variants[script.language];
  const options: DemoTranscriptOptions = { groupedRanges: [variant.number] };
  switch (scenario) {
    case "clean": break;
    case "miss": options.swapWord = variant.miss; break;
    case "skip": options.skipSentence = 1; break;
    case "restart": options.restartBeforeToken = variant.restart; break;
    case "longPause": options.pauseBeforeToken = { index: variant.pause, seconds: 5 }; break;
  }
  const demoEvents = buildDemoTranscript(script, options);
  return {
    demo: true, label: `Demo · ${script.language} · ${scenario}`, language: script.language, scenario,
    options: { demo: true, demoEvents }, duration: demoEvents.at(-1)?.at ?? 0,
  };
}
