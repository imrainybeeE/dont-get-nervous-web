import type { ScriptDocument } from "../../../src/ScriptModel/index.ts";

type HighlightRegistry = { set(name: string, highlight: unknown): void; delete(name: string): void };
type HighlightConstructor = new (...ranges: Range[]) => unknown;

let clearTimer: ReturnType<typeof setTimeout> | undefined;

/** Scrolls the reading view to a sentence (by its word range) and marks it for a moment. */
export function showSentence(document: ScriptDocument, column: HTMLElement, tokens: { lowerBound: number; upperBound: number }, smooth: boolean): void {
  const first = document.tokens[tokens.lowerBound], last = document.tokens[tokens.upperBound - 1];
  const index = document.paragraphs.findIndex(p => p.tokenRange.lowerBound <= tokens.lowerBound && tokens.lowerBound < p.tokenRange.upperBound);
  const paragraph = document.paragraphs[index], element = column.querySelectorAll("p")[index];
  if (!first || !last || !paragraph || !element) return;
  element.scrollIntoView({ block: "center", behavior: smooth ? "smooth" : "auto" });
  const text = element.firstChild;
  const registry = (globalThis.CSS as { highlights?: HighlightRegistry } | undefined)?.highlights;
  const Highlight = (globalThis as { Highlight?: HighlightConstructor }).Highlight;
  if (!(text instanceof Text) || !registry || !Highlight) return;
  const range = element.ownerDocument.createRange();
  const offset = paragraph.utf16Range.lowerBound;
  range.setStart(text, Math.max(0, Math.min(text.length, first.utf16Range.lowerBound - offset)));
  range.setEnd(text, Math.max(0, Math.min(text.length, last.utf16Range.upperBound - offset)));
  registry.set("shown-sentence", new Highlight(range));
  clearTimeout(clearTimer);
  clearTimer = setTimeout(() => registry.delete("shown-sentence"), 2600);
}
