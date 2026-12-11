import { useRef, useState } from "react";
import { Button } from "../components/Button.tsx";
import { Dialog } from "../components/Dialog.tsx";
import { IconButton } from "../components/IconButton.tsx";
import { useWithdrawToast } from "../components/Toast.tsx";
import { ModalSheet } from "../components/ModalSheet.tsx";
import { DeleteIcon } from "../icons/Icons.tsx";
import { useDocumentActions, useDocumentList, useRecentlyDeleted, useRecoveryEntries, type DocumentResult } from "../data/documents.ts";
import { dayInWords, loneTabs, recoveryTab, recoveryText, tabSource } from "./deletedLogic.ts";
import { actionError } from "./homeLogic.ts";
import { CopyName } from "../components/CopyName.tsx";

export function RecentlyDeleted({ open, onClose }: { open: boolean; onClose(): void }) {
  const deleted = useRecentlyDeleted();
  const { entries } = useRecoveryEntries();
  const { documents } = useDocumentList({ includeArchived: true });
  const actions = useDocumentActions();
  const [busy, setBusy] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const [confirm, setConfirm] = useState<{ kind: "document" | "tab"; id: string; title: string }>();
  const withdraw = useWithdrawToast();
  // The row leaves with its button, so focus goes back to the top of the list.
  const backToTop = () => { if (!document.querySelector(".deleted-content")?.contains(document.activeElement)) document.getElementById("deleted-heading")?.focus({ preventScroll: true }); };
  // Success shows as the row leaving the list; toasts would sit under this modal sheet.
  const run = async (id: string, work: () => Promise<DocumentResult<unknown>>) => {
    setBusy(id); setProblem(undefined);
    try {
      const result = await work();
      if (!result.ok) setProblem(actionError(result.error));
      // Home's "Deleted … Undo" for this speech no longer has anything to undo.
      else withdraw(`document:${id}`);
    } catch (error) { setProblem(actionError(error)); }
    finally { setBusy(undefined); }
  };
  const tabs = loneTabs(deleted.tabs);
  const empty = !deleted.documents.length && !tabs.length && !entries.length;
  const removeForGood = () => {
    if (!confirm) return;
    setConfirm(undefined);
    void run(confirm.id, () => actions.removeForGood(confirm.kind, confirm.id)).then(() => document.getElementById("deleted-heading")?.focus({ preventScroll: true }));
  };
  // Cancel or Escape goes back to the button that asked; Safari doesn't focus a tapped button, so it is kept here.
  const asker = useRef<HTMLElement | null>(null);
  const deleteButton = (kind: "document" | "tab", id: string, title: string, disabled = false) =>
    <IconButton variant="quiet" size="small" className="deleted-forever" label={`Delete “${title}” for good`} icon={<DeleteIcon/>}
      disabled={disabled || busy === id} onClick={event => { asker.current = event.currentTarget; setConfirm({ kind, id, title }); }}/>;
  return <ModalSheet open={open} labelledBy="deleted-heading" onRequestClose={onClose} onClosed={() => {
    setProblem(undefined);
    // Emptied, the link that opened this goes away with it: New speech takes focus rather than the page.
    const left = document.activeElement;
    if (!left || left === document.body || left.closest("dialog:not([open])")) document.querySelector<HTMLElement>(".home-new")?.focus({ preventScroll: true });
  }}>
    <div className="deleted-content">
      <h2 id="deleted-heading" tabIndex={-1} data-autofocus="">Recently deleted</h2>
      {deleted.status === "error" && <p className="deleted-note" role="alert">Couldn't read your deleted speeches.</p>}
      {problem && <p className="deleted-note" role="alert">{problem}</p>}
      {empty && deleted.status === "ready" && <p className="deleted-note">Nothing here. Speeches and tabs you delete wait here for 30 days in case you want them back.</p>}
      {(deleted.documents.length > 0 || tabs.length > 0) && <p className="deleted-note">Anything here is deleted for good 30 days after you deleted it.</p>}
      {entries.length > 0 && <section aria-labelledby="recovery-heading">
        <h3 id="recovery-heading">Needs your attention</h3>
        <ul className="deleted-list">
          {entries.map(entry => {
            const scriptID = recoveryTab(entry);
            return <li key={entry.id}>
              <span className="deleted-text"><span>{recoveryText(entry)}</span></span>
              {scriptID && <Button variant="quiet" size="small" busy={busy === entry.id}
                onClick={() => void run(entry.id, () => actions.recoverGroup(entry.id, { scriptIDs: [scriptID] }))}>Give it its own speech</Button>}
            </li>;
          })}
        </ul>
      </section>}
      {deleted.documents.length > 0 && <section aria-labelledby="deleted-documents-heading">
        <h3 id="deleted-documents-heading">Speeches</h3>
        <ul className="deleted-list">
          {deleted.documents.map(({ document, deleteIDs }) => <li key={document.id}>
            <span className="deleted-text">
              <strong><CopyName name={document.title} lines={2}/></strong>
              <span>{[document.tabs.length === 1 ? "1 tab" : `${document.tabs.length} tabs`, dayInWords(document.deletedAt) && `deleted ${dayInWords(document.deletedAt)!.toLowerCase()}`].filter(Boolean).join(", ")}</span>
            </span>
            <Button variant="quiet" size="small" busy={busy === document.id}
              onClick={() => void run(document.id, () => actions.restoreDocument(document.id, deleteIDs)).then(backToTop)}>Restore</Button>
            {deleteButton("document", document.id, document.title)}
          </li>)}
        </ul>
      </section>}
      {tabs.length > 0 && <section aria-labelledby="deleted-tabs-heading">
        <h3 id="deleted-tabs-heading">Tabs</h3>
        <ul className="deleted-list">
          {tabs.map(tab => {
            const title = tab.tab?.script.title ?? "A tab still arriving";
            return <li key={tab.scriptID}>
              <span className="deleted-text"><strong><CopyName name={title} lines={2}/></strong><span>{tabSource(tab, documents)}</span></span>
              <Button variant="quiet" size="small" busy={busy === tab.scriptID} disabled={!tab.tab}
                onClick={() => void run(tab.scriptID, () => tab.legacyDeletedAt
                  ? actions.restoreLegacyTab(tab.scriptID, tab.legacyDeletedAt)
                  : actions.restoreTab(tab.scriptID, tab.deleteIDs))}>Restore</Button>
              {deleteButton("tab", tab.scriptID, title, !tab.tab)}
            </li>;
          })}
        </ul>
      </section>}
    </div>
    <Dialog open={!!confirm} onClose={() => setConfirm(undefined)} returnFocusRef={asker} title={confirm ? `Delete “${confirm.title}” for good?` : ""}
      actions={[{ label: "Delete for good", variant: "primary", onClick: removeForGood }]}>
      <p data-destructive="">You can't restore it after this.</p>
    </Dialog>
  </ModalSheet>;
}
