// The demo take for Blackout, built from the backend's own transcript builder: the English sample with a wrong word
// ("puzzle" for "problem"), a filler, a skipped sentence, a restart (the speaker backs up to the start of a sentence)
// and a seven-second pause mid-sentence, long enough for both hint levels. Other languages get a plain run with
// one wrong word and the same pause.
import type { Script, ScriptDocument } from "../../../../src/ScriptModel/index.ts";
import type { TranscriptEvent } from "../../../../src/ScriptTracking/index.ts";
import { buildDemoTranscript, type DemoTranscriptOptions } from "../../backend/DemoSpeechSource.ts";

export const stuckSeconds = 7;

export function blackoutScene(script: Script, document: ScriptDocument): TranscriptEvent[] {
  const count = document.tokens.length;
  const find = (text: string) => document.tokens.findIndex((token) => token.text === text);
  const sentenceStart = (sentence: number) => document.sentences[sentence]?.tokenRange.lowerBound ?? count;
  const events: TranscriptEvent[] = [];
  let offset = 0;
  const say = (lowerBound: number, upperBound: number, options: DemoTranscriptOptions = {}, gapAfter = 0) => {
    if (upperBound <= lowerBound) return;
    const part = buildDemoTranscript(script, { ...options, tokenRange: { lowerBound, upperBound } });
    const end = part.at(-1)?.at ?? 0;
    for (const event of part) {
      if (event.kind === "ended") continue;
      events.push(event.kind === "audioLevel" ? { ...event, at: event.at + offset } : {
        ...event, at: event.at + offset,
        words: event.words.map((word) => ({
          ...word, start: word.start === undefined ? undefined : word.start + offset,
          end: word.end === undefined ? undefined : word.end + offset,
        })),
      });
    }
    offset += end + gapAfter;
  };

  if (script.language === "en" && find("problem") >= 0) {
    const so = sentenceStart(4);
    const learn = find("learn");
    say(0, so, { swapWord: { index: find("problem"), replacement: "puzzle" }, filler: { beforeToken: find("forty") }, skipSentence: 3 });
    say(so, so + 7, {}, 0.5);
    say(so, learn, {}, stuckSeconds);
    say(learn, count);
  } else {
    const stuckAt = Math.min(count - 1, sentenceStart(1) + 3);
    say(0, stuckAt, { swapWord: { index: Math.min(5, count - 1), replacement: script.language === "zh" ? "问" : "salah" } }, stuckSeconds);
    say(stuckAt, count);
  }
  events.push({ kind: "audioLevel", level: 0, at: offset }, { kind: "ended", at: offset });
  return events;
}
