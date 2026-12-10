// Editing a tab's script in place, laid out like the reading view so nothing jumps: one element per line, headings
// in heading type, blank lines as paragraph breaks. The browser does the editing (typing, Enter, paste as plain text,
// undo, input methods, spellcheck); this only keeps the lines' styles and the plain text. Typing stages a draft (kept
// across reloads); leaving the editor saves the script.
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { LanguageDetector } from "../../../src/ScriptImport/index.ts";
import { ScriptLanguage, type ScriptDocument } from "../../../src/ScriptModel/index.ts";
import { useDocumentActions } from "../data/documents.ts";
import { scriptBlocks } from "../script/ScriptView.tsx";
import { forgetTyping, keepTyping } from "../data/pendingTyping.ts";
import { lineAt, lineKinds, offsetOf } from "./lines.ts";
import "./editor.css";

export interface ScriptEditorHandle {
  /** Saves pending typing into the script. Resolves when stored (or when there was nothing to save). */
  save(): Promise<void>;
}

interface Props {
  scriptID: string;
  /** The text to edit: typing kept as the page closed, else the draft if one is waiting, else the script. */
  initial: string;
  /** What is already stored as the draft (or the script); when initial differs, it is staged at once. */
  staged: string;
  /** The script as stored; leaving saves whenever the text differs from it. */
  stored: string;
  caret?: number | undefined;
  lang: string;
  /** Leave editing (after a save, or when there was nothing to save). byKey: Escape, so focus should stay on the script. */
  onDone(byKey: boolean): void;
}

const stageDelay = 400;

function lineElement(text: string): HTMLDivElement {
  const line = document.createElement("div");
  line.className = "ed-line";
  line.append(text === "" ? document.createElement("br") : text);
  return line;
}
function render(field: HTMLElement, text: string): string[] {
  const lines = text.split("\n");
  field.replaceChildren(...lines.map(lineElement));
  style(field, lines);
  return lines;
}
function style(field: HTMLElement, lines: readonly string[]): void {
  const kinds = lineKinds(lines);
  [...field.children].forEach((line, i) => {
    const kind = kinds[i] ?? "text";
    line.className = "ed-line ed-" + kind;
    // An empty line needs a break to have height and hold the caret.
    if (!line.firstChild) line.append(document.createElement("br"));
  });
}
/** The lines, when the field is still one plain element per line; undefined when an edit left another shape. */
function plainLines(field: HTMLElement): string[] | undefined {
  const lines: string[] = [];
  for (const line of field.childNodes) {
    if (!(line instanceof HTMLDivElement)) return undefined;
    let text = "";
    const nodes = [...line.childNodes];
    for (const [i, node] of nodes.entries()) {
      if (node instanceof Text && !node.data.includes("\n")) text += node.data;
      else if (node instanceof HTMLBRElement && i === nodes.length - 1) continue;
      else return undefined;
    }
    lines.push(text);
  }
  return lines.length ? lines : undefined;
}
/** Text length from the start of a line element to a point inside it. */
function columnOf(line: Element, node: Node, offset: number): number {
  if (node === line) return [...line.childNodes].slice(0, offset).reduce((sum, child) => sum + (child instanceof Text ? child.data.length : 0), 0);
  let column = 0;
  for (const child of line.childNodes) {
    if (child === node || child.contains(node)) return column + (node instanceof Text ? offset : 0);
    if (child instanceof Text) column += child.data.length;
  }
  return column;
}
function caretIn(field: HTMLElement, lines: readonly string[]): number | undefined {
  const selection = getSelection();
  if (!selection?.rangeCount || !field.contains(selection.focusNode)) return undefined;
  const node = selection.focusNode!, offset = selection.focusOffset;
  if (node === field) return offsetOf(lines, Math.min(offset, lines.length - 1), offset >= lines.length ? lines.at(-1)?.length ?? 0 : 0);
  const line = [...field.children].findIndex(child => child === node || child.contains(node));
  return line < 0 ? undefined : offsetOf(lines, line, columnOf(field.children[line]!, node, offset));
}
/** Puts the caret at `offset` and returns the line it is on. */
function placeCaret(field: HTMLElement, lines: readonly string[], offset: number): Element | undefined {
  const { line, column } = lineAt(lines, offset);
  const element = field.children[line];
  if (!element) return undefined;
  const range = document.createRange();
  let left = column, placed = false;
  for (const child of element.childNodes) {
    if (!(child instanceof Text)) continue;
    if (left <= child.data.length) { range.setStart(child, left); placed = true; break; }
    left -= child.data.length;
  }
  if (!placed) range.setStart(element, 0);
  range.collapse(true);
  const selection = getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  return element;
}
/** Puts the field back into one plain element per line, keeping the caret, after an edit that left another shape. */
function reshape(field: HTMLElement): string[] {
  const selection = getSelection();
  const marker = document.createTextNode("");
  if (selection?.rangeCount && field.contains(selection.focusNode)) {
    const range = selection.getRangeAt(0).cloneRange();
    range.collapse(false);
    range.insertNode(marker);
  }
  const raw = field.innerText.replace(/\r\n?/g, "\n");
  marker.remove();
  const at = raw.indexOf("");
  const text = raw.replace("", "").replace(/\n$/, "");
  const lines = render(field, text);
  placeCaret(field, lines, at < 0 ? text.length : at);
  return lines;
}

export const ScriptEditor = forwardRef<ScriptEditorHandle, Props>(function ScriptEditor({ scriptID, initial, staged: alreadyStaged, stored, caret, lang, onDone }, ref) {
  const actions = useDocumentActions();
  const field = useRef<HTMLDivElement>(null);
  const [empty, setEmpty] = useState(initial === "");
  const [problem, setProblem] = useState<string>();
  const saved = useRef(stored);
  const staged = useRef(alreadyStaged);
  const latest = useRef(initial);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const composing = useRef(false);

  const stage = async () => {
    clearTimeout(timer.current);
    const body = latest.current;
    if (body === staged.current) return;
    // A tab whose saved text was too short to tell (a blank one, say) takes the language of what is typed into it.
    const language = LanguageDetector.detect(saved.current) === undefined ? LanguageDetector.detect(body) : undefined;
    const result = await actions.stageDraft(scriptID, language ? { body, language, locale: ScriptLanguage.defaultLocaleIdentifier(language) } : { body });
    if (result.ok) { staged.current = body; if (latest.current === body) forgetTyping(scriptID); }
    else setProblem("Your typing couldn't be kept as a draft. Keep the tab open and try again.");
  };
  // One save at a time: finishing and unmounting can both ask, and a second save runs after the first.
  const saving = useRef<Promise<void>>(undefined);
  const save = async (): Promise<void> => {
    while (saving.current) await saving.current.catch(() => undefined);
    const run = (async () => {
      // Typing that ends where it began changes nothing; a draft left behind would keep the tab in edit mode.
      if (latest.current === saved.current) {
        clearTimeout(timer.current);
        if (!(await actions.discardDraft(scriptID)).ok) {
          setProblem("Your changes couldn't be saved yet. They're kept as a draft; try again.");
          throw new Error("discard failed");
        }
        staged.current = saved.current;
        forgetTyping(scriptID);
        return;
      }
      await stage();
      const result = await actions.saveDraft(scriptID);
      if (result.ok) { saved.current = latest.current; setProblem(undefined); }
      else { setProblem("Your changes couldn't be saved yet. They're kept as a draft; try again."); throw new Error("save failed"); }
    })();
    saving.current = run;
    try { await run; } finally { if (saving.current === run) saving.current = undefined; }
  };
  useImperativeHandle(ref, () => ({ save: () => save().catch(() => undefined) }));

  // The field's lines belong to the browser while editing; React renders none of them.
  useLayoutEffect(() => {
    const element = field.current;
    if (!element) return;
    // Rendered once; a second mount pass (React's StrictMode) keeps what is there.
    const lines = (element.firstChild && plainLines(element)) || render(element, initial);
    // Don't take focus from a field the student is typing in, such as a new tab's name.
    const active = document.activeElement;
    if (active !== element && (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || (active instanceof HTMLElement && active.isContentEditable))) return;
    element.focus({ preventScroll: true });
    const at = placeCaret(element, lines, Math.max(0, Math.min(caret ?? initial.length, initial.length)));
    // A caret out of sight (Edit script on a long script puts it at the end) is brought to the middle of the view.
    const scroller = element.closest<HTMLElement>("#script");
    if (at && scroller) {
      const line = at.getBoundingClientRect(), view = scroller.getBoundingClientRect();
      if (line.top < view.top || line.bottom > view.bottom) scroller.scrollTop += line.top - view.top - (view.height - line.height) / 2;
    }
  }, []);
  // Recovered typing becomes a draft straight away, ahead of anything typed next.
  useEffect(() => {
    if (initial === staged.current) return;
    timer.current = setTimeout(() => { void stage(); }, 0);
    return () => clearTimeout(timer.current);
  }, []);
  // Leaving the tab mid-typing still keeps the work. Only a real unmount saves: StrictMode's rehearsal unmount is
  // followed at once by a mount, and saving then would commit a recovered draft and close the editor mid-typing.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimeout(timer.current);
      queueMicrotask(() => { if (!mounted.current) void save().catch(() => undefined); });
    };
  }, []);
  // So does reloading or closing the page, or switching away from it, before the draft was staged.
  useEffect(() => {
    const keep = () => {
      if (latest.current === staged.current) return;
      keepTyping(scriptID, latest.current);
      void stage();
    };
    const hidden = () => { if (document.visibilityState === "hidden") keep(); };
    window.addEventListener("pagehide", keep);
    document.addEventListener("visibilitychange", hidden);
    return () => { window.removeEventListener("pagehide", keep); document.removeEventListener("visibilitychange", hidden); };
  }, [scriptID]);

  // Plain text only: no bold or italics, and a soft line break is a new line like Enter. (React's onBeforeInput is
  // a polyfill without inputType, so this listens to the browser's own event.)
  useEffect(() => {
    const element = field.current;
    if (!element) return;
    const before = (event: InputEvent) => {
      if (event.inputType.startsWith("format")) event.preventDefault();
      else if (event.inputType === "insertLineBreak") { event.preventDefault(); document.execCommand("insertParagraph"); }
    };
    element.addEventListener("beforeinput", before);
    return () => element.removeEventListener("beforeinput", before);
  }, []);

  const changed = () => {
    const element = field.current;
    if (!element || composing.current) return;
    let lines = plainLines(element);
    if (lines) style(element, lines);
    else lines = reshape(element);
    const text = lines.join("\n");
    if (text === latest.current) return;
    latest.current = text;
    setEmpty(text === "");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => { void stage(); }, stageDelay);
  };
  const insertPlain = (text: string) => { document.execCommand("insertText", false, text.replace(/\r\n?/g, "\n")); };
  const finish = (byKey = false) => { void save().then(() => onDone(byKey), () => undefined); };

  return <div className="script-editor">
    <div ref={field} className={`script-editor-field${empty ? " is-empty" : ""}`} contentEditable suppressContentEditableWarning
      role="textbox" aria-multiline="true" aria-label="Script" lang={lang} spellCheck
      data-placeholder="Type or paste your speech. Start a line with # for a heading."
      aria-placeholder="Type or paste your speech. Start a line with # for a heading."
      onInput={changed}
      onCompositionStart={() => { composing.current = true; }}
      onCompositionEnd={() => { composing.current = false; changed(); }}
      onPaste={event => { event.preventDefault(); insertPlain(event.clipboardData.getData("text/plain")); }}
      onDrop={event => {
        event.preventDefault();
        const text = event.dataTransfer.getData("text/plain");
        if (!text) return;
        const doc = document as Document & { caretRangeFromPoint?(x: number, y: number): Range | null };
        const range = doc.caretRangeFromPoint?.(event.clientX, event.clientY);
        if (range) { getSelection()?.removeAllRanges(); getSelection()?.addRange(range); }
        insertPlain(text);
      }}
      onBlur={() => finish()}
      onKeyDown={event => {
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); finish(true); return; }
        if ((event.metaKey || event.ctrlKey) && /^[biu]$/i.test(event.key)) event.preventDefault();
      }} />
    {problem && <p className="script-editor-problem" role="alert">{problem}</p>}
  </div>;
});

/** Where in the script's text a click in the reading view landed, so editing starts there. */
export function caretFromClick(document: ScriptDocument, column: HTMLElement, x: number, y: number): number | undefined {
  type CaretDocument = Document & {
    caretRangeFromPoint?(x: number, y: number): Range | null;
    caretPositionFromPoint?(x: number, y: number): { offsetNode: Node; offset: number } | null;
  };
  const doc = column.ownerDocument as CaretDocument;
  const hit = doc.caretPositionFromPoint?.(x, y) ?? (() => {
    const range = doc.caretRangeFromPoint?.(x, y);
    return range ? { offsetNode: range.startContainer, offset: range.startOffset } : null;
  })();
  if (!hit) return undefined;
  const element = hit.offsetNode instanceof Element ? hit.offsetNode : hit.offsetNode.parentElement;
  const paragraph = element?.closest("p");
  if (!paragraph || !column.contains(paragraph)) return undefined;
  const index = [...column.querySelectorAll("p")].indexOf(paragraph as HTMLParagraphElement);
  const block = scriptBlocks(document).filter(b => b.kind === "paragraph")[index];
  const start = block?.kind === "paragraph" ? block.parts[0]?.start : undefined;
  return start === undefined ? undefined : start + hit.offset;
}
