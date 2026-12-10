import { DocumentError, type DocumentRepository, type DocumentSnapshot, type NewTab, type StoredScript } from "../../../src/Storage/index.ts";
import { Observable } from "../../../src/Support/Observable.ts";
import { parseUUID, type UUID } from "../../../src/Support/UUID.ts";

type Draft = Readonly<NewTab>;
type Location =
  | { kind: "live"; documentID: UUID }
  | { kind: "deleted"; documentID: UUID; reason: "tab" | "document" | "legacy" }
  | { kind: "unavailable"; documentID?: UUID };
export type EditorTab = Readonly<Location & { scriptID: UUID; draft?: Draft }>;
export interface TabEditorSnapshot {
  readonly active?: EditorTab;
  readonly drafts: readonly EditorTab[];
  readonly recoveryDrafts: readonly EditorTab[];
}

function locate(snapshot: DocumentSnapshot, scriptID: UUID): Location {
  // A failed or corrupt projection is not evidence of deletion. Never write through it.
  if (snapshot.status !== "ready" || snapshot.error) return {kind:"unavailable"};
  const live = snapshot.documents.find(d=>d.tabs.some(t=>t.script.id===scriptID));
  if (live) return {kind:"live",documentID:live.id};
  const tab = snapshot.deletedTabs.find(t=>t.scriptID===scriptID);
  if (tab) return {kind:"deleted",documentID:tab.documentID,reason:tab.deleteIDs.length ? "tab" : "legacy"};
  const parent = snapshot.deletedDocuments.find(({document:d})=>d.tabs.some(t=>t.script.id===scriptID) || d.pendingTabIDs.includes(scriptID));
  if (parent) return {kind:"deleted",documentID:parent.document.id,reason:"document"};
  const pending = snapshot.documents.find(d=>d.pendingTabIDs.includes(scriptID));
  return {kind:"unavailable",documentID:pending?.id};
}

/** Device-context editor state. Routes follow script identity, not a remembered document ID.
 * Drafts survive route changes, sync and reload in a separate local IndexedDB store; never synced.
 * A future editor renders recoveryDrafts and chooses explicitly whether to save after restoring or discard.
 */
export class TabEditor extends Observable {
  readonly #documents: DocumentRepository;
  readonly #stop: () => void;
  #activeID?: UUID;
  #snapshot: TabEditorSnapshot = Object.freeze({drafts:Object.freeze([]),recoveryDrafts:Object.freeze([])});

  constructor(documents: DocumentRepository) {
    super();
    this.#documents = documents;
    this.#stop = documents.subscribe(()=>this.#publish());
    this.#publish();
  }

  getSnapshot = (): TabEditorSnapshot => this.#snapshot;

  #publish(): void {
    const source = this.#documents.getSnapshot();
    const byID = new Map(source.drafts.map(d=>[d.id,Object.freeze({...d.fields})]));
    const view = (scriptID: UUID): EditorTab => Object.freeze({
      ...locate(source,scriptID), scriptID, draft:byID.get(scriptID),
    });
    const drafts = Object.freeze([...byID.keys()].map(view));
    this.#snapshot = Object.freeze({
      active:this.#activeID===undefined ? undefined : view(this.#activeID),
      drafts, recoveryDrafts:Object.freeze(drafts.filter(t=>t.kind!=="live")),
    });
    this.changed();
  }

  selectTab(scriptID: UUID): void {
    const id = parseUUID(scriptID) ?? scriptID;
    if (id===this.#activeID) return;
    this.#activeID = id;
    this.#publish();
  }

  clearSelection(): void {
    if (this.#activeID===undefined) return;
    this.#activeID = undefined;
    this.#publish();
  }

  /** Await commit; on rejection the caller retains the input and offers retry. */
  stageDraft(scriptID: UUID, fields: NewTab): Promise<void> {
    return this.#documents.stageDraft(scriptID,fields);
  }

  async discardDraft(scriptID: UUID): Promise<void> {
    const id = parseUUID(scriptID) ?? scriptID;
    const draft = this.#documents.getSnapshot().drafts.find(d=>d.id===id);
    if (draft) await this.#documents.discardDraft(id,draft.version);
  }

  /** Explicit save only. The repository rechecks visibility inside its write transaction, closing the race
   * with a deletion committed after our snapshot. Failed saves and newer drafts remain durable. */
  async saveDraft(scriptID: UUID): Promise<StoredScript | undefined> {
    const id = parseUUID(scriptID) ?? scriptID;
    // Refresh before reading the draft's version: a draft staged a moment ago may not be in the snapshot yet.
    await this.#documents.refresh();
    const source = this.#documents.getSnapshot();
    const draft = source.drafts.find(d=>d.id===id);
    if (!draft) return undefined;
    const location = locate(source,id);
    if (location.kind!=="live") throw source.error ?? new DocumentError(location.kind==="deleted" ? "deleted" : "pendingData");
    return this.#documents.saveDraft(id,draft.version);
  }

  close(): void { this.#stop(); }
}
