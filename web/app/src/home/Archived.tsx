import { useState } from "react";
import { Button } from "../components/Button.tsx";
import { CopyName } from "../components/CopyName.tsx";
import { ModalSheet } from "../components/ModalSheet.tsx";
import { useWithdrawToast } from "../components/Toast.tsx";
import { useDocumentActions, type DocumentView } from "../data/documents.ts";
import { dayInWords } from "./deletedLogic.ts";
import { actionError } from "./homeLogic.ts";

export function Archived({ open, onClose, documents }: { open: boolean; onClose(): void; documents: readonly DocumentView[] }) {
  const actions = useDocumentActions();
  const [busy, setBusy] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const withdraw = useWithdrawToast();
  // Success shows as the row leaving the list; toasts would sit under this modal sheet. Home's "Archived … Undo" for
  // it has nothing left to undo, and the row's button leaves with it, so focus goes to the heading.
  const unarchive = async (item: DocumentView) => {
    setBusy(item.id); setProblem(undefined);
    try {
      const result = await actions.setArchived(item.id, false);
      if (!result.ok) setProblem(actionError(result.error));
      else withdraw(`document:${item.id}`);
    } catch (error) { setProblem(actionError(error)); }
    finally { setBusy(undefined); }
    if (!document.querySelector(".deleted-content")?.contains(document.activeElement)) document.getElementById("archived-heading")?.focus({ preventScroll: true });
  };
  return <ModalSheet open={open} labelledBy="archived-heading" onRequestClose={onClose} onClosed={() => {
    setProblem(undefined);
    // Emptied, the link that opened this goes away with it: New speech takes focus rather than the page.
    const left = document.activeElement;
    if (!left || left === document.body || left.closest("dialog:not([open])")) document.querySelector<HTMLElement>(".home-new")?.focus({ preventScroll: true });
  }}>
    <div className="deleted-content">
      <h2 id="archived-heading" tabIndex={-1} data-autofocus="">Archived</h2>
      {problem && <p className="deleted-note" role="alert">{problem}</p>}
      {documents.length === 0
        ? <p className="deleted-note">Nothing archived. Archive a speech from its card menu to put it away without deleting it.</p>
        : <ul className="deleted-list">
          {documents.map(document => <li key={document.id}>
            <span className="deleted-text">
              <strong><CopyName name={document.title} lines={2}/></strong>
              <span>{[document.tabs.length === 1 ? "1 tab" : `${document.tabs.length} tabs`, dayInWords(document.archivedAt) && `archived ${dayInWords(document.archivedAt)!.toLowerCase()}`].filter(Boolean).join(", ")}</span>
            </span>
            <Button variant="quiet" size="small" busy={busy === document.id} onClick={() => void unarchive(document)}>Unarchive</Button>
          </li>)}
        </ul>}
    </div>
  </ModalSheet>;
}
