import { useState } from "react";
import { Button } from "../components/Button.tsx";
import { CopyName } from "../components/CopyName.tsx";
import { ModalSheet } from "../components/ModalSheet.tsx";
import { useDocumentActions, type DocumentView } from "../data/documents.ts";
import { dayInWords } from "./deletedLogic.ts";
import { actionError } from "./homeLogic.ts";

export function Archived({ open, onClose, documents }: { open: boolean; onClose(): void; documents: readonly DocumentView[] }) {
  const actions = useDocumentActions();
  const [busy, setBusy] = useState<string>();
  const [problem, setProblem] = useState<string>();
  // Success shows as the row leaving the list; toasts would sit under this modal sheet.
  const unarchive = async (document: DocumentView) => {
    setBusy(document.id); setProblem(undefined);
    try {
      const result = await actions.setArchived(document.id, false);
      if (!result.ok) setProblem(actionError(result.error));
    } catch (error) { setProblem(actionError(error)); }
    finally { setBusy(undefined); }
  };
  return <ModalSheet open={open} labelledBy="archived-heading" onRequestClose={onClose} onClosed={() => setProblem(undefined)}>
    <div className="deleted-content">
      <h2 id="archived-heading" tabIndex={-1} data-autofocus="">Archived</h2>
      {problem && <p className="deleted-note" role="alert">{problem}</p>}
      {documents.length === 0
        ? <p className="deleted-note">Nothing archived. Archive a speech from its card menu to put it away without deleting it.</p>
        : <ul className="deleted-list">
          {documents.map(document => <li key={document.id}>
            <span className="deleted-text">
              <strong><CopyName name={document.title}/></strong>
              <span>{[document.tabs.length === 1 ? "1 tab" : `${document.tabs.length} tabs`, dayInWords(document.archivedAt) && `archived ${dayInWords(document.archivedAt)!.toLowerCase()}`].filter(Boolean).join(", ")}</span>
            </span>
            <Button variant="quiet" size="small" busy={busy === document.id} onClick={() => void unarchive(document)}>Unarchive</Button>
          </li>)}
        </ul>}
    </div>
  </ModalSheet>;
}
