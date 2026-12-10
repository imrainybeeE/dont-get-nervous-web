import { ScriptDocument, type Script, type ScriptLanguage, type ScriptSection, type Strictness } from "../ScriptModel/index.ts";
import { indices } from "../Support/Range.ts";
import { canonical, graphemes, trimmingWhitespacesAndNewlines } from "../Support/Text.ts";
import { containsFolded, exactOccurrences } from "./TextRules.ts";
import { newUUID, type UUID } from "../Support/UUID.ts";
import { ScriptEditProposal } from "./Types.ts";

/** A problem with a tool call the model can fix, such as a section name that doesn't exist. */
export class CoachToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CoachToolError";
  }
}

/** The app implements this over its database. Sentence and paragraph numbers in the text start at 1. */
export interface CoachToolbox {
  script(section?: string): Promise<string>;
  searchScript(query: string): Promise<string>;
  rehearsalHistory(limit: number): Promise<string>;
  troubleSpots(limit: number): Promise<string>;
  takeDetails(takeID: string): Promise<string>;
  estimateDuration(section?: string): Promise<string>;
  /** Throws unless `original` occurs exactly once in the script. */
  proposeScriptEdit(original: string, replacement: string, reason: string): Promise<ScriptEditProposal>;
  sentenceCount(): Promise<number>;
}

export interface TakeSummary {
  id: string;
  date: Date;
  mode: string;
  /** 0–100. */
  percentFromMemory: number;
  /** 0–100. */
  accuracy: number;
  duration: number;
  /** Words per minute, or characters per minute for Mandarin. */
  pace: number;
  restarts: number;
  hints: number;
  /** Accuracy (0–100) by index into `ScriptDocument.paragraphs`. */
  paragraphAccuracy: Record<number, number>;
  /** Indices into `ScriptDocument.sentences`. */
  troubleSentences: number[];
  missedWords: string[];
}

type TakeSummaryDefaults = "restarts" | "hints" | "paragraphAccuracy" | "troubleSentences" | "missedWords";
export const TakeSummary = {
  make({ restarts = 0, hints = 0, paragraphAccuracy = {}, troubleSentences = [], missedWords = [], ...fields }:
    Omit<TakeSummary, TakeSummaryDefaults> & Partial<Pick<TakeSummary, TakeSummaryDefaults>>): TakeSummary {
    return { ...fields, restarts, hints, paragraphAccuracy, troubleSentences, missedWords };
  },
};

export interface InMemoryCoachToolbox extends CoachToolbox {
  readonly scriptID: UUID;
  readonly title: string;
  readonly strictness: Strictness;
  readonly document: ScriptDocument;
  /** Newest first. */
  readonly takes: TakeSummary[];
}

const defaultWordsPerMinute = 130;
const defaultMandarinCharactersPerMinute = 250;
const maxEditLength = 400;
export const rounded = (value: number): number => Math.sign(value) * Math.round(Math.abs(value));
export function parseIntString(value: string): number | undefined {
  if (!/^[+-]?[0-9]+$/.test(value)) return undefined;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : undefined;
}

/** A toolbox over one script and a list of takes. */
export const InMemoryCoachToolbox = {
  defaultWordsPerMinute, defaultMandarinCharactersPerMinute, maxEditLength,

  make({ scriptID = newUUID(), title, document, strictness = "verbatim", takes = [] }: {
    scriptID?: UUID; title: string; document: ScriptDocument; strictness?: Strictness; takes?: TakeSummary[];
  }): InMemoryCoachToolbox {
    takes = [...takes].sort((a, b) => b.date.getTime() - a.date.getTime());
    const mandarin = document.language === "zh";
    const hasSentence = (index: number) => index >= 0 && index < document.sentences.length && Number.isInteger(index);
    const sectionName = (section: ScriptSection) => `${section.index + 1}. ${section.title ?? "(Opening)"}`;

    function matchingSections(query?: string): readonly ScriptSection[] {
      const trimmed = trimmingWhitespacesAndNewlines(query ?? "");
      if (!trimmed) return document.sections;
      const number = parseIntString(trimmed);
      const numbered = number === undefined ? undefined : document.sections[number - 1];
      if (numbered) return [numbered];
      const matches = document.sections.filter((section) => section.title !== undefined && containsFolded(section.title, trimmed));
      if (matches.length) return matches;
      throw new CoachToolError(`There is no section called “${trimmed}”. Sections: ${document.sections.map(sectionName).join(", ")}.`);
    }

    function describe(take: TakeSummary): string {
      const paceUnit = mandarin ? "characters/min" : "words/min";
      // Browser locale and timezone format the dates.
      const date = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "numeric" });
      return [
        `Take ${take.id}`, date.format(take.date), take.mode,
        `${rounded(take.percentFromMemory)}% from memory`, `${rounded(take.accuracy)}% accurate`, InMemoryCoachToolbox.clock(take.duration),
        `${rounded(take.pace)} ${paceUnit}`, `${take.restarts} restart${take.restarts === 1 ? "" : "s"}`, `${take.hints} hint${take.hints === 1 ? "" : "s"}`,
      ].join(" · ");
    }

    return {
      scriptID, title, strictness, document, takes,
      async script(section) {
        const lines = [`“${title}” · ${coachName(document.language)} · ${coachDescription(strictness)} · ${document.sentences.length} sentences`];
        for (const match of matchingSections(section)) {
          lines.push("", `## ${sectionName(match)}`);
          for (const paragraph of document.paragraphs.slice(match.paragraphRange.lowerBound, match.paragraphRange.upperBound)) {
            lines.push(`P${paragraph.index + 1}`);
            for (const sentence of indices(paragraph.sentenceRange)) lines.push(`S${sentence + 1} ${document.textOfSentence(sentence)}`);
          }
        }
        return lines.join("\n");
      },
      async searchScript(query) {
        const trimmed = trimmingWhitespacesAndNewlines(query);
        if (!trimmed) throw new CoachToolError("The search query is empty.");
        const matches = document.sentences.filter(({ index }) => containsFolded(document.textOfSentence(index), trimmed));
        if (!matches.length) return `No sentences contain “${trimmed}”.`;
        return matches.slice(0, 20).map(({ index, paragraph }) => `S${index + 1} (P${paragraph + 1}): ${document.textOfSentence(index)}`).join("\n");
      },
      async rehearsalHistory(limit) {
        if (!takes.length) return "No rehearsals yet.";
        return takes.slice(0, limit).map(describe).join("\n");
      },
      async troubleSpots(limit) {
        const recent = takes.slice(0, 10);
        if (!recent.length) return "No rehearsals yet, so there are no trouble spots.";
        const counts = new Map<number, number>();
        for (const take of recent) {
          for (const sentence of new Set(take.troubleSentences)) {
            if (hasSentence(sentence)) counts.set(sentence, (counts.get(sentence) ?? 0) + 1);
          }
        }
        if (!counts.size) return `No sentence went wrong in the last ${recent.length} takes.`;
        return [...counts].sort(([a, aCount], [b, bCount]) => bCount - aCount || a - b).slice(0, limit).map(([sentence, count]) =>
          `S${sentence + 1}: went wrong in ${count} of the last ${recent.length} takes. “${document.textOfSentence(sentence)}”`).join("\n");
      },
      async takeDetails(takeID) {
        const take = takes.find((take) => canonical(take.id) === canonical(takeID));
        if (!take) throw new CoachToolError(`There is no take with ID “${takeID}”. Recent take IDs: ${takes.slice(0, 5).map((take) => take.id).join(", ") || "none"}.`);
        const lines = [describe(take), "Paragraphs:"];
        for (const [paragraph, accuracy] of Object.entries(take.paragraphAccuracy).sort(([a], [b]) => Number(a) - Number(b))) {
          lines.push(`  P${Number(paragraph) + 1}: ${rounded(accuracy)}% accurate`);
        }
        lines.push("Trouble spots:");
        for (const sentence of take.troubleSentences) {
          if (hasSentence(sentence)) lines.push(`  S${sentence + 1}: ${document.textOfSentence(sentence)}`);
        }
        lines.push(`Missed words: ${take.missedWords.length ? take.missedWords.join(", ") : "none"}`);
        return lines.join("\n");
      },
      async estimateDuration(section) {
        const matches = matchingSections(section);
        const unit = mandarin ? "characters" : "words";
        const measured = takes.slice(0, 5).map(({ pace }) => pace).filter((pace) => pace > 0);
        const pace = measured.length ? measured.reduce((sum, pace) => sum + pace, 0) / measured.length
          : mandarin ? defaultMandarinCharactersPerMinute : defaultWordsPerMinute;
        const source = measured.length ? "your recent average" : "a typical speaking pace";
        const lines = [`At ${rounded(pace)} ${unit} per minute (${source}):`];
        let total = 0;
        for (const match of matches) {
          const tokens = document.tokens.slice(match.tokenRange.lowerBound, match.tokenRange.upperBound);
          const count = mandarin ? tokens.reduce((sum, token) => sum + graphemes(token.text).length, 0) : tokens.length;
          const seconds = count / pace * 60;
          total += seconds;
          lines.push(`  ${sectionName(match)}: ${InMemoryCoachToolbox.clock(seconds)} (${count} ${unit})`);
        }
        lines.push(`Total: ${InMemoryCoachToolbox.clock(total)}`);
        return lines.join("\n");
      },
      async proposeScriptEdit(original, replacement, reason) {
        if (!original) throw new CoachToolError("`original` is empty. Copy the exact words to change from the script.");
        if (canonical(original) === canonical(replacement)) throw new CoachToolError("`replacement` is the same as `original`.");
        if (canonical(trimmingWhitespacesAndNewlines(original)) === canonical(trimmingWhitespacesAndNewlines(document.body))) {
          throw new CoachToolError("Do not replace the whole speech. Help the student improve one phrase instead.");
        }
        if (graphemes(original).length > maxEditLength || graphemes(replacement).length > maxEditLength) {
          throw new CoachToolError("Edits must be small: change a phrase or a sentence or two at a time.");
        }
        const occurrences = exactOccurrences(document.body, original);
        if (occurrences !== 1) throw new CoachToolError(occurrences === 0
          ? "That text isn't in the script. Copy `original` exactly from get_script, without the S numbers."
          : `That text appears ${occurrences} times. Include more words so it matches only one place.`);
        const first = document.tokens[0];
        const last = document.tokens.at(-1);
        // Omitting punctuation, headings or cues cannot turn a whole-speech rewrite into a local edit,
        // even when the speech has only one spoken token.
        if (first && last
          && exactOccurrences(original, document.body.slice(first.utf16Range.lowerBound, last.utf16Range.upperBound)) > 0) {
          throw new CoachToolError("Do not replace the whole speech. Help the student improve one phrase instead.");
        }
        return ScriptEditProposal.make({ scriptID, original, replacement, reason });
      },
      async sentenceCount() { return document.sentences.length; },
    };
  },

  makeFromScript(script: Script, takes: TakeSummary[] = []): InMemoryCoachToolbox {
    return InMemoryCoachToolbox.make({ scriptID: script.id, title: script.title, document: new ScriptDocument(script), strictness: script.strictness, takes });
  },

  clock(seconds: number): string {
    const whole = rounded(seconds);
    return `${Math.trunc(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
  },
};

export function coachName(language: ScriptLanguage): string {
  switch (language) {
    case "en": return "English";
    case "ms": return "Bahasa Melayu";
    case "zh": return "Mandarin";
  }
}

export function coachDescription(strictness: Strictness): string {
  switch (strictness) {
    case "verbatim": return "word for word (every word counts)";
    case "meaning": return "key ideas (own wording is fine)";
  }
}
