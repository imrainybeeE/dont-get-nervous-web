// The trackers in real browser engines, replaying the recognised speech the fixtures recorded, with the recorded
// word boundaries and content words. Every step and the final state must match the recording.
import { describe, expect, test } from "vitest";
import { ScriptDocument, type ScriptLanguage, type Strictness } from "../../src/ScriptModel/index.ts";
import { setChineseWordSegmenter } from "../../src/ScriptModel/WordTokenizer.ts";
import { ScriptTrackers, TokenStatus, TrackerEvent, type HeardWord, type TranscriptEvent } from "../../src/ScriptTracking/index.ts";
import { isIdeographic } from "../../src/Support/Text.ts";

interface Run {
  strictness: Strictness;
  timing: "timed" | "untimed";
  steps: { cursor: number; liveCursor: number; confirmedCursor: number; trackerEvents: unknown[] }[];
  final: { statuses: unknown[]; committedStatuses: unknown[]; cursor: number; liveCursor: number; confirmedCursor: number; events: unknown[] };
}
interface Fixture {
  language: ScriptLanguage;
  script: string;
  contentWords: boolean[];
  events: TranscriptEvent[];
  runs: Run[];
}
interface ScriptModelFixtures {
  documents: { body: string; document: { tokens: { text: string }[] } }[];
}

const tracking = import.meta.glob<Fixture>("../../fixtures/tracking/*.json", { eager: true, import: "default" });
const model = Object.values(import.meta.glob<ScriptModelFixtures>("../../fixtures/script-model.json", { eager: true, import: "default" }))[0];

function recordedDocument(fixture: Fixture): ScriptDocument {
  if (fixture.language === "zh") {
    const queue = (model?.documents.find((d) => d.body === fixture.script)?.document.tokens ?? [])
      .map((t) => t.text)
      .filter((text) => [...text].every((c) => isIdeographic(c)));
    setChineseWordSegmenter((run) => {
      const pieces: string[] = [];
      let joined = "";
      while (joined.length < run.length && queue.length > 0 && run.startsWith(joined + (queue[0] as string))) {
        const next = queue.shift() as string;
        pieces.push(next);
        joined += next;
      }
      return joined === run ? pieces : [...run];
    });
  }
  try {
    const document = new ScriptDocument(fixture.script, fixture.language);
    document.tokens.forEach((token, i) => ((token as { isContentWord: boolean }).isContentWord = fixture.contentWords[i] as boolean));
    return document;
  } finally {
    setChineseWordSegmenter(undefined);
  }
}

const untimed = (event: TranscriptEvent): TranscriptEvent =>
  event.kind === "volatile" || event.kind === "final"
    ? { ...event, words: event.words.map((w: HeardWord) => ({ text: w.text, confidence: w.confidence })) }
    : event;

describe.skipIf(Object.keys(tracking).length === 0)("trackers in this browser match the recorded replays", () => {
  for (const [path, fixture] of Object.entries(tracking)) {
    for (const run of fixture.runs) {
      test(`${path.split("/").pop()} ${run.strictness}/${run.timing}`, () => {
        const tracker = ScriptTrackers.make(recordedDocument(fixture), run.strictness);
        fixture.events.forEach((raw, index) => {
          const events = tracker.ingest(run.timing === "untimed" ? untimed(raw) : raw);
          const step = run.steps[index];
          const { cursor, liveCursor, confirmedCursor } = tracker.snapshot;
          expect({ cursor, liveCursor, confirmedCursor }, `step ${index + 1}`).toEqual({ cursor: step?.cursor, liveCursor: step?.liveCursor, confirmedCursor: step?.confirmedCursor });
          expect(events.map(TrackerEvent.encode), `step ${index + 1}`).toEqual(step?.trackerEvents);
        });
        const snapshot = tracker.snapshot;
        expect(snapshot.committedStatuses.map(TokenStatus.encode)).toEqual(run.final.committedStatuses);
        expect(snapshot.statuses.map(TokenStatus.encode)).toEqual(run.final.statuses);
        expect(snapshot.events.map(TrackerEvent.encode)).toEqual(run.final.events);
      });
    }
  }
});
