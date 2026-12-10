import { useMemo } from "react";
import { FadeEngine, MasterySnapshot, TokenMastery, type FadeSettings, type Visibility } from "../../../src/Memorise/index.ts";
import { ScriptDocument, type ScriptLanguage } from "../../../src/ScriptModel/index.ts";
import "./FadePreview.css";

/** A line of the student's own words as fading will leave it: from the start, then after each clean run that changes
 *  it, until it is gone. The sliders above it say when; this shows what. */
export function FadePreview({ text, language, fade }: { text: string; language: ScriptLanguage; fade: FadeSettings }) {
  const steps = useMemo(() => {
    const document = new ScriptDocument(text, language);
    if (!document.tokens.length) return [];
    const shown: { runs: number; visibility: Visibility[] }[] = [];
    // A key word in "Key words last" takes one more run; nothing changes after that.
    for (let runs = 0; runs <= fade.cleanRoundsToHidden + 1; runs++) {
      const mastery = MasterySnapshot.make({ revision: document.revision, tokens: document.tokens.map(() => TokenMastery.make({ cleanStreak: runs })), rounds: runs });
      const visibility = FadeEngine.visibility(document, mastery, fade);
      if (JSON.stringify(visibility) !== JSON.stringify(shown.at(-1)?.visibility)) shown.push({ runs, visibility });
    }
    return shown.map(step => ({ runs: step.runs, pieces: piecesOf(document, step.visibility) }));
  }, [text, language, fade]);
  if (!steps.length) return null;
  return <figure className="fade-preview" aria-label="How a line of your speech fades">
    {steps.map(step => <div key={step.runs} className="fade-preview-step">
      <span className="fade-preview-when">{step.runs === 0 ? "From the start" : step.runs === 1 ? "After 1 clean run" : `After ${step.runs} clean runs`}</span>
      <span className="fade-preview-line" lang={language}>{step.pieces.map((piece, index) => piece.display === undefined ? piece.text
        : <span key={index} className="fade-word" data-display={piece.display}>{piece.display === "initial"
          ? <><span>{piece.first}</span><span className="fade-blank">{piece.rest}</span></>
          : piece.display === "hidden" ? <span className="fade-blank">{piece.text}</span> : piece.text}</span>)}</span>
    </div>)}
  </figure>;
}

function piecesOf(document: ScriptDocument, visibility: readonly Visibility[]) {
  const pieces: { text: string; display?: Visibility; first?: string; rest?: string }[] = [];
  let at = 0;
  for (const token of document.tokens) {
    if (token.utf16Range.lowerBound > at) pieces.push({ text: document.body.slice(at, token.utf16Range.lowerBound) });
    const text = document.text(token.utf16Range);
    const [first = "", ...rest] = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)].map(part => part.segment);
    pieces.push({ text, display: visibility[token.index] ?? "shown", first, rest: rest.join("") });
    at = token.utf16Range.upperBound;
  }
  if (at < document.body.length) pieces.push({ text: document.body.slice(at) });
  return pieces;
}

/** The line the preview fades: the speech's first sentence, kept short. */
export function previewLine(document: ScriptDocument | undefined): string | undefined {
  if (!document?.sentences.length) return undefined;
  const sentence = document.textOfSentence(0).trim();
  const words = sentence.split(/\s+/u);
  return words.length > 12 ? words.slice(0, 12).join(" ") + "…" : sentence;
}

/** For Settings, before there is a speech: the same opening in each language. */
export const sampleLines: Record<ScriptLanguage, string> = {
  en: "Good morning, judges, and thank you for having me.",
  ms: "Selamat pagi, para hakim dan rakan-rakan sekalian.",
  zh: "各位评委，大家早上好，谢谢你们来听我的演讲。",
};
