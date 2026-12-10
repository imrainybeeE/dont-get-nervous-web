import type { ImportSnapshot, ScriptLanguage } from "../data/importing.ts";

export type Step = "choose" | "write";
export type Screen = Step | "working" | "review";

export const fileAccept = [".txt", ".md", ".docx", ".rtf", ".html", ".htm", ".pdf", "text/plain", "text/markdown", "text/html",
  "application/pdf", "application/rtf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"].join(",");

export const languageOptions: readonly { value: ScriptLanguage; label: string }[] = [
  { value: "en", label: "English" }, { value: "ms", label: "Malay" }, { value: "zh", label: "Mandarin" },
];
export const languageName = (language: ScriptLanguage) => languageOptions.find(option => option.value === language)!.label;

/** What the sheet shows: the import's state wins over the step the student picked. Typed text reads at once, so the
 * writing page stays up until its check is ready, instead of flashing a "reading" screen. */
export function screenFor({ status, draft, source }: Pick<ImportSnapshot, "status" | "draft" | "source">, step: Step): Screen {
  switch (status) {
    case "importing": return source === "text" && step === "write" ? "write" : "working";
    case "dictating": case "cancelling": return "working";
    case "review": return "review";
    case "saving": case "saved": case "error": return draft ? "review" : step;
    case "idle": return step;
  }
}

/** Closing would lose something the student made or is making. */
export function hasUnsavedWork({ status, draft }: Pick<ImportSnapshot, "status" | "draft">, step: Step, typed: string): boolean {
  if (status === "importing" || status === "dictating") return true;
  if (draft && (status === "review" || status === "error")) return true;
  return step === "write" && status !== "saved" && !!typed.trim();
}

export function workingText({ status, source, progress }: Pick<ImportSnapshot, "status" | "source" | "progress">): string {
  if (status === "cancelling") return "Stopping…";
  if (status === "dictating") return "Listening. Read your script out loud.";
  switch (source) {
    case "photos": return progress && progress.total > 1
      ? `Reading photo ${Math.min(progress.completed + 1, progress.total)} of ${progress.total}`
      : "Reading your photo…";
    case "file": return "Reading your file…";
    case "dictation": return "Starting the microphone…";
    default: return "Reading your script…";
  }
}

/** How long the script is, as the student would count it: words, or characters in Mandarin. */
export function scriptCount(text: string, language: ScriptLanguage | undefined): string {
  if (language === "zh") {
    const characters = text.match(/\p{Script=Han}/gu)?.length ?? 0;
    return characters === 1 ? "1 character" : `${characters} characters`;
  }
  const words = text.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}'’-]*/gu)?.length ?? 0;
  return words === 1 ? "1 word" : `${words} words`;
}
