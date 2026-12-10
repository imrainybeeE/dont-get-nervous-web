import type { ScriptLanguage } from "../ScriptModel/index.ts";
import { graphemes, isIdeographic, trimmingWhitespaces } from "../Support/Text.ts";
import { LanguageDetector } from "./LanguageDetector.ts";

export interface ImportedDraft {
  title?: string | undefined;
  body: string;
  language?: ScriptLanguage | undefined;
  warnings: string[];
}

export const ImportedDraft = {
  make(title: string | undefined, body: string, language: ScriptLanguage | undefined, warnings: string[] = []): ImportedDraft {
    return { title, body, language, warnings };
  },
};

export type ImportErrorReason =
  | { kind: "unsupported"; message: string }
  | { kind: "unreadable"; message: string }
  | { kind: "empty" };

export class ImportError extends Error {
  readonly reason: ImportErrorReason;

  constructor(reason: ImportErrorReason) {
    super(ImportError.describe(reason));
    this.name = "ImportError";
    this.reason = reason;
  }

  static unsupported(message: string): ImportError {
    return new ImportError({ kind: "unsupported", message });
  }

  static unreadable(message: string): ImportError {
    return new ImportError({ kind: "unreadable", message });
  }

  static empty(): ImportError {
    return new ImportError({ kind: "empty" });
  }

  private static describe(reason: ImportErrorReason): string {
    switch (reason.kind) {
      case "unsupported":
      case "unreadable":
        return reason.message;
      case "empty":
        return "No script text was found.";
    }
  }
}

export function fromText(text: string): ImportedDraft {
  let lines: string[] = [];
  for (const raw of normalised(text).split("\n")) {
    const trimmed = trimmingWhitespaces(raw);
    const line = trimmed.replace(/^(?:[-*•]|\p{Nd}+\.)\s+/u, "");
    const isListItem = line !== trimmed;
    const last = lines.at(-1);
    if (line === "") {
      if (last !== undefined && last !== "") lines.push("");
    } else if (line.startsWith("#")) {
      if (last !== undefined && last !== "") lines.push("");
      lines.push(line);
    } else if (!isListItem && last !== undefined && isWrapped(last, line)) {
      lines[lines.length - 1] = `${last} ${line}`;
    } else {
      lines.push(line);
    }
  }
  if (lines.at(-1) === "") lines.pop();

  let title: string | undefined;
  const first = lines[0];
  const label = first?.match(/^title\s*:/iu);
  if (first !== undefined && label) {
    // A labelled title is never part of the speech, whatever follows it.
    const name = trimmingWhitespaces(first.slice(label[0].length));
    title = name === "" ? undefined : name;
    lines.shift();
    if (lines[0] === "") lines.shift();
  } else {
    title = lines.map(headingName).find((name) => name !== undefined);
    if (title === undefined && first !== undefined && !first.startsWith("#")) {
      const characters = graphemes(first);
      const lastCharacter = characters.at(-1);
      if (characters.length <= 60 && !endsSentence(first) && lastCharacter !== undefined && !",;，；".includes(lastCharacter)) {
        title = first;
        if (lines.length > 1 && lines[1] === "") lines = lines.slice(2);
      }
    }
  }
  const body = lines.join("\n");
  return ImportedDraft.make(title, body, LanguageDetector.detect(body),
    body === "" ? ["No script text was found. Type or paste your script to start."] : []);
}

const invisibleCharacters = new Set(["\u00AD", "\u200B", "\u200C", "\u200D", "\u2060", "\uFEFF"]);

function normalised(text: string): string {
  const visible = [...text].filter((scalar) => !invisibleCharacters.has(scalar)).join("");
  return visible
    .replace(/\r\n|[\r\u0085\u2028]/gu, "\n")
    .replace(/\u2029/gu, "\n\n")
    .replace(/[\u00A0\u202F]/gu, " ");
}

function headingName(line: string): string | undefined {
  if (!line.startsWith("#")) return undefined;
  const name = trimmingWhitespaces(line.replace(/^#+/u, ""));
  return name === "" ? undefined : name;
}

/** A hard-wrapped line: the sentence goes on, and the next line starts with a lowercase Latin letter. */
function isWrapped(previous: string, line: string): boolean {
  const last = graphemes(previous).at(-1);
  return previous !== "" && !previous.startsWith("#") && !endsSentence(previous)
    && last !== undefined && !isHan(last) && /^(?=\p{Script=Latin})\p{Ll}/u.test(line);
}

export function endsSentence(line: string): boolean {
  return /[.!?。！？…]["'”’)\]」』]*$/u.test(line);
}

/** `isHan`: the first scalar is ideographic. */
export const isHan = (character: string): boolean => isIdeographic(character);
