import type { DocumentActions, DocumentView } from "../data/documents.ts";
import type { ReportEvidence } from "../data/report.ts";
import type { ToastNotice } from "../components/Toast.tsx";
import { wordsText } from "../report/evidence.ts";
import { noticeName } from "../data/shortTitle.ts";

export const languageNames = { en: "English", ms: "Malay", zh: "Mandarin" } as const;

export function firstRun(status: string, documents: readonly DocumentView[], error?: unknown): boolean {
  return status === "ready" && !error && documents.length === 0;
}

// A heading ("# Opening") is the first line of a block, as ScriptDocument reads it: structure, not speech.
// Blank lines go too: a clamped preview would end on an empty line that shows only the ellipsis.
// A title made from the first sentence isn't repeated: the preview starts after it, unless nothing would be left.
export function previewText(body: string, title?: string): string {
  const lines = body.split(/\r?\n/);
  const text = lines.filter((line, i) => !(line.trimStart().startsWith("#") && (i === 0 || lines[i - 1]!.trim() === "")))
    .filter(line => line.trim() !== "").join("\n").trim();
  const name = title?.trim();
  if (!name || name.endsWith("…") || !text.startsWith(name)) return text;
  const rest = /^[.!?。！？]+\s*|^\n/.exec(text.slice(name.length));
  const after = rest && text.slice(name.length + rest[0].length).trim();
  return after || text;
}

export interface Box { left: number; top: number; right: number; bottom: number }
export type MenuAnchor = { kind: "button"; button: Box } | { kind: "press"; card: Box; x: number; y: number };

/** Where a card's menu opens, in viewport coordinates. From More it hangs from the button, flipping up when there's no
 * room below. From a long press it opens below or above the card, else beside the finger, and never under it. */
export function menuPlacement(menu: { width: number; height: number }, view: Box, anchor: MenuAnchor, gap = 8, finger = 28): { left: number; top: number } {
  const { width, height } = menu;
  const clamp = ({ left, top }: { left: number; top: number }) => ({
    left: Math.max(view.left + gap, Math.min(left, view.right - width - gap)),
    top: Math.max(view.top + gap, Math.min(top, view.bottom - height - gap)),
  });
  if (anchor.kind === "button") {
    const { button } = anchor;
    const below = button.bottom + height + gap <= view.bottom;
    return clamp({ left: button.right - width, top: below ? button.bottom : button.top - height });
  }
  const { card, x, y } = anchor;
  const clear = ({ left, top }: { left: number; top: number }) =>
    x <= left - finger || x >= left + width + finger || y <= top - finger || y >= top + height + finger;
  const candidates = [
    { left: card.left, top: card.bottom + gap }, { left: card.left, top: card.top - gap - height },
    { left: x + finger, top: y - height / 2 }, { left: x - finger - width, top: y - height / 2 },
  ].map(clamp);
  return candidates.find(clear) ?? candidates.reduce((best, next) =>
    Math.abs(next.left + width / 2 - x) > Math.abs(best.left + width / 2 - x) ? next : best);
}
export function documentHash(document: DocumentView): string | undefined {
  const id = document.tabs[0]?.script.id ?? document.pendingTabIDs[0];
  return id ? "#/doc/" + document.id + "/" + id : undefined;
}

export function lastTime(evidence: Pick<ReportEvidence, "memoryWords">): string {
  const words = evidence.memoryWords;
  return words ? wordsText(words) + " last time" : "Rehearsed before your last edit";
}

export function actionError(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "Couldn't save that change.";
}

export async function rename(actions: Pick<DocumentActions, "renameDocument">, document: DocumentView, draft: string, toast: (notice: ToastNotice) => void) {
  const name = draft.trim();
  if (!name || name === document.title) return;
  try {
    const result = await actions.renameDocument(document.id, name);
    if (!result.ok) toast({ message: actionError(result.error) });
  } catch (error) { toast({ message: actionError(error) }); }
}

export async function remove(actions: Pick<DocumentActions, "deleteDocument">, document: DocumentView, toast: (notice: ToastNotice) => void) {
  try {
    const result = await actions.deleteDocument(document.id);
    if (!result.ok) { toast({ message: actionError(result.error) }); return; }
    toast({ message: `Deleted “${noticeName(document.title)}”`, subject: `document:${document.id}`, action: { label: "Undo", onClick: () => {
      void (async () => {
        try {
          const restored = await result.value();
          if (!restored.ok) toast({ message: actionError(restored.error) });
        } catch (error) { toast({ message: actionError(error) }); }
      })();
    } } });
  } catch (error) { toast({ message: actionError(error) }); }
}

/** The copy's ID once it is made. */
export async function duplicate(actions: Pick<DocumentActions, "duplicateDocument">, document: DocumentView, toast: (notice: ToastNotice) => void): Promise<string | undefined> {
  try {
    const result = await actions.duplicateDocument(document.id);
    toast({ message: result.ok ? `Made “${noticeName(result.value.title)}”` : actionError(result.error) });
    return result.ok ? result.value.id : undefined;
  } catch (error) { toast({ message: actionError(error) }); return undefined; }
}

export async function archive(actions: Pick<DocumentActions, "setArchived">, document: DocumentView, toast: (notice: ToastNotice) => void) {
  try {
    const result = await actions.setArchived(document.id, true);
    if (!result.ok) { toast({ message: actionError(result.error) }); return; }
    toast({ message: `Archived “${noticeName(document.title)}”`, subject: `document:${document.id}`, action: { label: "Undo", onClick: () => {
      void actions.setArchived(document.id, false).then(undone => { if (!undone.ok) toast({ message: actionError(undone.error) }); },
        error => toast({ message: actionError(error) }));
    } } });
  } catch (error) { toast({ message: actionError(error) }); }
}
