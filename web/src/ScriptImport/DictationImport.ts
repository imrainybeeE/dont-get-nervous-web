import type { ScriptLanguage } from "../ScriptModel/index.ts";
import type { HeardWord, RecognitionRequest, SpeechSource } from "../ScriptTracking/index.ts";
import { graphemes, isLetter, isNumber, trimmingWhitespacesAndNewlines } from "../Support/Text.ts";
import { ImportedDraft, isHan } from "./ScriptImporter.ts";

export const paragraphPause = 1.2;

export function fromDictation(words: HeardWord[], language: ScriptLanguage): ImportedDraft {
  let body = "";
  let previousEnd: number | undefined;
  let startsSentence = true;
  let last: string | undefined;
  for (const word of words) {
    const characters = graphemes(trimmingWhitespacesAndNewlines(word.text));
    const first = characters[0];
    if (first === undefined) continue;
    if (word.start !== undefined && previousEnd !== undefined && word.start - previousEnd >= paragraphPause) {
      body += "\n\n";
      startsSentence = true;
    } else if (last !== undefined && needsSpace(last, first)) {
      body += " ";
    }
    for (const character of characters) {
      const piece = startsSentence && language !== "zh" ? character.toUpperCase() : character;
      body += piece;
      last = graphemes(piece).at(-1);
      if (isLetter(character) || isNumber(character)) startsSentence = false;
      if (".!?。！？".includes(character)) startsSentence = true;
    }
    previousEnd = word.end;
  }
  return ImportedDraft.make(undefined, body, language, body === "" ? ["No words were heard. Try dictating again."] : []);
}

/** The dictation flow (the `coach dictate` command): run the speech source until it ends, keeping
 *  confirmed words only, then make a draft from them. The caller ends dictation with `source.stop()`. */
export async function fromSpeechSource(source: SpeechSource, request: RecognitionRequest): Promise<ImportedDraft> {
  const heard: HeardWord[] = [];
  for await (const event of await source.start(request)) {
    if (event.kind === "final") heard.push(...event.words);
  }
  return fromDictation(heard, request.language);
}

function needsSpace(last: string, next: string): boolean {
  if (isChinese(last) && isChinese(next)) return false;
  if (",.;:!?…%)]}”’".includes(next)) return false;
  return !"([{“‘".includes(last);
}

function isChinese(character: string): boolean {
  return isHan(character) || "，。、；：！？（）「」『』《》".includes(character);
}
