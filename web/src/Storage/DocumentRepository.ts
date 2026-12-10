import { HanReading, type ScriptLanguage, type Strictness } from "../ScriptModel/index.ts";
import { Observable } from "../Support/Observable.ts";
import { newUUID, parseUUID, type UUID } from "../Support/UUID.ts";
import { ensureSeed, migrateDocuments } from "./DocumentMigration.ts";
import { deletedDocuments, deletedTabs, project, projectionStores, tabDeletedAt, type DocumentView, type Member, type Op,
  type ProjectedDocument, type Projection, type UndoToken, type RestoreResult, type MigrationRecoveryEntry,
  type DeletedDocumentView, type DeletedTabView } from "./DocumentProjection.ts";
import { decodeDocumentOp, encodeDocument, maxTitleLength, type DocumentAction, type PlacementRef } from "./DocumentRecords.ts";
import type { CoachDatabase, Context, StoreRecords } from "./Schema.ts";
import { ScriptRepository } from "./ScriptRepository.ts";
import { touch } from "./SyncedModel.ts";
import type { StoredScript } from "./Values.ts";
export type { DocumentView, UndoToken, RestoreResult, MigrationRecoveryEntry, DeletedDocumentView, DeletedTabView } from "./DocumentProjection.ts";

export interface NewTab { title?: string; body?: string; language?: ScriptLanguage; locale?: string; strictness?: Strictness }
export type DocumentDraft = StoreRecords["documentDraft"];
export type DocumentErrorReason = "notFound" | "deleted" | "staleOwner" | "invalidOrder" | "staleOrder" | "invalidTitle"
  | "invalidUndo" | "pendingData" | "migrationFailed" | "persistenceFailed" | "corruptRecord" | "clockOverflow" | "staleDraft";
export class DocumentError extends Error {
  readonly reason: DocumentErrorReason;
  readonly current?: unknown;
  constructor(reason: DocumentErrorReason, current?: unknown) {
    super("DocumentError." + reason); this.name = "DocumentError"; this.reason = reason; this.current = current;
  }
}
export interface DocumentSnapshot {
  revision: number;
  status: "loading" | "ready" | "error";
  documents: DocumentView[];
  deletedDocuments: DeletedDocumentView[];
  deletedTabs: DeletedTabView[];
  recoveryEntries: MigrationRecoveryEntry[];
  /** Device-local drafts, read with the same durable revision as the document projection. */
  drafts: DocumentDraft[];
  pendingSync: number;
  error?: DocumentError;
}
const snapshotStores = [...projectionStores,"documentDraft" as const];
const stores = [...projectionStores, "setting" as const];
const empty = (): DocumentSnapshot => ({
  revision: -1, status: "loading", documents: [], deletedDocuments: [], deletedTabs: [], recoveryEntries: [], drafts: [], pendingSync: 0,
});
const normalizeTitle = (title: string, fallback: string) => {
  if (typeof title !== "string" || title.length > maxTitleLength) throw new DocumentError("invalidTitle");
  return title.trim() || fallback;
};
/** "Pitch (copy)", then "Pitch (copy 2)" and on; a copy of a copy counts from the original's name. Names in Recently
 * deleted are taken too, so a new copy never repeats one shown there. */
function copyTitle(title: string, p: Projection): string {
  const taken = [...live(p).map(d => d.view.title), ...deletedDocuments(p).map(d => d.document.title)];
  const base = title.replace(/ \(copy(?: \d+)?\)$/u, "");
  for (let n = 1; ; n++) {
    const name = n === 1 ? `${base} (copy)` : `${base} (copy ${n})`;
    if (!taken.includes(name)) return name;
  }
}
const live = (p: Projection, archived = true) => p.documents.filter(d => d.visible && (archived || !d.view.archived));
function findDoc(p: Projection, id: UUID): ProjectedDocument | undefined {
  const normalized = parseUUID(id) ?? id;
  const direct = p.documents.find(d => d.view.id === normalized);
  if (direct) return direct;
  const alias = p.aliases.get(normalized);
  return alias ? p.documents.find(d => d.view.id === alias) : undefined;
}
function doc(p: Projection, id: UUID, allowDeleted = false): ProjectedDocument {
  const d = findDoc(p, id);
  if (!d) throw new DocumentError("notFound");
  if (d.view.recoveryRequired) throw new DocumentError("corruptRecord", d.view);
  if (!allowDeleted && !d.visible) throw new DocumentError("deleted");
  return d;
}
function member(p: Projection, scriptID: UUID, allowDeleted = false): Member {
  const m = p.members.get(parseUUID(scriptID) ?? scriptID);
  if (!m) throw new DocumentError("notFound");
  const owner = findDoc(p, m.documentID);
  if (owner?.view.recoveryRequired) throw new DocumentError("corruptRecord", owner.view);
  if (!allowDeleted) {
    if (!m.tab) throw new DocumentError("pendingData");
    if (m.tab.deletedAt || m.deletes.length || !owner?.visible) throw new DocumentError("deleted");
  }
  return m;
}
const refs = (members: Member[]): PlacementRef[] => members.map(({scriptID, placementID}) => ({scriptID, placementID}));
const equal = (a: UUID[], b: UUID[]) => a.length === b.length && a.every((v,i) => v === b[i]);
function permutation(request: UUID[], current: UUID[], view: unknown): UUID[] {
  const ids = request.map(id => parseUUID(id) ?? id);
  if (new Set(ids).size !== ids.length || ids.some(id => !current.includes(id))) throw new DocumentError("invalidOrder", view);
  if (ids.length !== current.length) throw new DocumentError("staleOrder", view);
  return ids;
}
async function freshID(context: Context): Promise<UUID> {
  for (let attempt = 0; attempt < 32; attempt++) {
    const id = newUUID();
    if (!await context.get("script", id) && !await context.get("document", id) && !await context.get("documentop", id)) return id;
  }
  throw new DocumentError("corruptRecord");
}
type LocalAction = Exclude<DocumentAction, {action: "create"}> | Omit<Extract<DocumentAction, {action: "create"}>, "createdAt">;
async function append(context: Context, action: LocalAction, id?: UUID): Promise<Op> {
  const time = Math.max(Date.now(), ((await context.get("documentState", "clock"))?.value ?? 0) + 1);
  if (!Number.isFinite(new Date(time).getTime())) throw new DocumentError("clockOverflow");
  // Use the same durable sequence for creation order and event order.
  const payload = action.action === "create" ? {...action, createdAt: new Date(time).toISOString()} : action;
  const op: Op = { id: id ?? await freshID(context), updatedAt: new Date(time), needsUpload: true, payload: { schemaVersion: 1, ...payload } };
  // Apply exactly the same validation as a remote operation before writing the outbox.
  decodeDocumentOp(encodeDocument(op.payload));
  if ("documentID" in action) await ensureSeed(context, action.documentID);
  await context.put("documentop", op);
  await context.put("documentState", { key: "clock", value: time });
  return op;
}
/** Deleted speeches in Recently deleted, deleted at or before `cutoff`. One that needs recovery is left alone. */
function removableDocuments(p: Projection, cutoff: number): ProjectedDocument[] {
  const listed = new Set(deletedDocuments(p).map(d => d.document.id));
  return p.documents.filter(d => listed.has(d.view.id) && !d.view.recoveryRequired && d.view.deletedAt!.getTime() <= cutoff);
}
/** Tabs listed on their own in Recently deleted (not inside a deleted speech), deleted at or before `cutoff`. */
function removableTabs(p: Projection, cutoff: number): Member[] {
  return deletedTabs(p).filter(t => !t.parentDeleted && !findDoc(p, t.documentID)?.view.recoveryRequired)
    .map(t => p.members.get(t.scriptID)!).filter(m => tabDeletedAt(m) <= cutoff);
}
async function eraseDocument(context: Context, d: ProjectedDocument): Promise<void> {
  for (const m of d.members) await eraseTab(context, m, d.view.deletedAt!);
}
async function eraseTab(context: Context, m: Member, deletedAt = new Date(tabDeletedAt(m))): Promise<void> {
  // Every erased tab carries its own delete, so undoing the speech's delete can't bring it back.
  if (!m.deletes.length) {
    await ensureSeed(context, m.documentID);
    await append(context, {action: "deleteTab", scriptID: m.scriptID});
  }
  await context.delete("documentDraft", m.scriptID);
  const record = await context.get("script", m.scriptID);
  if (!record) return;
  record.deletedAt ??= deletedAt;
  record.body = "";
  touch(record);
  await context.put("script", record);
}
/** The Han reading table stays out of the first download. Everything that reads a script gets it
 *  from this snapshot, so one with a Han character waits for the table and an English-only library never fetches it. */
function needsHanReading(next: DocumentSnapshot): boolean {
  const han = /\p{Script=Han}/u;
  return next.documents.some(d => d.tabs.some(t => han.test(t.script.body))) || next.drafts.some(d => han.test(d.fields.body ?? ""));
}
function snapshot(p: Projection,drafts: DocumentDraft[]): DocumentSnapshot {
  return { revision: p.revision, status: "ready", documents: live(p).map(d => d.view), deletedDocuments: deletedDocuments(p),
    deletedTabs: deletedTabs(p), recoveryEntries: p.recovery, drafts, pendingSync: p.pendingSync };
}
/** IndexedDB is the authority even when another browser connection has committed a change. */
export class DocumentRepository extends Observable {
  readonly database: CoachDatabase;
  readonly #scripts: ScriptRepository;
  #snapshot = empty();
  #stop: () => void;
  #closed = false;
  #refreshing?: Promise<void>;
  #refreshAgain = false;
  #timer?: ReturnType<typeof setInterval>;
  readonly #onVisibility = () => { if (globalThis.document?.visibilityState !== "hidden") void this.refresh(); };
  constructor(database: CoachDatabase) {
    super();
    this.database = database;
    this.#scripts = new ScriptRepository(database);
    this.#stop = database.subscribeDocuments(() => { void this.refresh(); });
    if (typeof window !== "undefined") {
      window.addEventListener("focus", this.#onVisibility);
      document.addEventListener("visibilitychange", this.#onVisibility);
      // Polling also heals a missed notification (and is a fallback without BroadcastChannel).
      this.#timer = setInterval(this.#onVisibility, 1000);
    }
  }
  async initialize(storage?: Pick<Storage, "getItem">): Promise<void> {
    let raw: string | null;
    try {
      raw = (storage ?? (typeof window !== "undefined" || typeof globalThis.localStorage !== "undefined" ? globalThis.localStorage : undefined))
        ?.getItem("dgn.documents.v1") ?? null;
      await this.database.withContext(stores, "readwrite", context => migrateDocuments(context, raw));
    } catch (error) {
      this.#snapshot = { ...this.#snapshot, status: "error", error: new DocumentError("migrationFailed") };
      this.changed();
      throw new DocumentError("migrationFailed", error instanceof Error ? error.name : undefined);
    }
    await this.refresh();
    if (this.#snapshot.status === "error") throw this.#snapshot.error;
  }
  getSnapshot(): DocumentSnapshot { return this.#snapshot; }
  override subscribe(listener: () => void): () => void {
    const off = super.subscribe(listener);
    void this.refresh();
    return off;
  }
  refresh(): Promise<void> {
    if (this.#closed) return Promise.resolve();
    if (this.#refreshing) { this.#refreshAgain = true; return this.#refreshing; }
    this.#refreshing = (async () => {
      do {
        this.#refreshAgain = false;
        try {
          const next = await this.database.withContext(snapshotStores, "readonly", async ctx => {
            const revision = (await ctx.get("documentState", "revision"))?.value ?? 0;
            if (this.#snapshot.status === "ready" && this.#snapshot.revision >= revision) return undefined;
            return snapshot(await project(ctx),await ctx.all("documentDraft"));
          });
          if (next && needsHanReading(next)) await HanReading.load();
          if (!this.#closed && next && (this.#snapshot.status !== "ready" || next.revision > this.#snapshot.revision)) {
            this.#snapshot = next;
            this.changed();
          }
        } catch {
          if (!this.#closed) {
            this.#snapshot = { ...this.#snapshot, status: "error", error: new DocumentError("persistenceFailed") };
            this.changed();
          }
        }
      } while (this.#refreshAgain && !this.#closed);
    })().finally(() => { this.#refreshing = undefined; });
    return this.#refreshing;
  }
  close(): void {
    this.#closed = true;
    this.#stop();
    if (this.#timer !== undefined) clearInterval(this.#timer);
    if (typeof window !== "undefined") {
      window.removeEventListener("focus", this.#onVisibility);
      document.removeEventListener("visibilitychange", this.#onVisibility);
    }
  }
  private read(): Promise<Projection> {
    return this.database.withContext([...projectionStores], "readonly", project);
  }
  private async change<T>(body: (ctx: Context, p: Projection) => Promise<T>, withDraft = false): Promise<T> {
    try {
      const result = await this.database.withContext(withDraft ? [...stores,"documentDraft"] : stores, "readwrite", async ctx => {
        const p = await project(ctx);
        return body(ctx, p);
      });
      await this.refresh();
      return result;
    } catch (error) {
      if (error instanceof DocumentError) throw error;
      throw new DocumentError("persistenceFailed", error instanceof Error ? error.name : undefined);
    }
  }
  async list({includeArchived = false}: {includeArchived?: boolean} = {}): Promise<DocumentView[]> {
    return live(await this.read(), includeArchived).map(d => d.view);
  }
  async document(id: UUID, {includeDeleted = false}: {includeDeleted?: boolean} = {}): Promise<DocumentView | undefined> {
    const d = findDoc(await this.read(), id);
    return d && (d.visible || includeDeleted && d.deletes.length) ? d.view : undefined;
  }
  /** Old route IDs can be ambiguous; never pick a remapped group arbitrarily. */
  async resolveLegacyRoute(id: string): Promise<{documentID?: UUID; recoveryRequired: boolean}> {
    const p = await this.read();
    const normalized = parseUUID(id) ?? id;
    const alias = p.aliases.get(normalized);
    const direct = p.documents.some(d => d.view.id === normalized);
    if (p.aliases.has(normalized) && (!alias || (direct && alias !== normalized)))
      return {recoveryRequired:true};
    return {documentID: alias ?? (direct ? normalized : undefined), recoveryRequired:false};
  }
  async getTab(scriptID: UUID): Promise<{documentID: UUID; tab: StoredScript; placementID: UUID} | undefined> {
    const p = await this.read();
    const m = p.members.get(parseUUID(scriptID) ?? scriptID);
    return m?.tab && !m.tab.deletedAt && !m.deletes.length && findDoc(p, m.documentID)?.visible
      ? {documentID: m.documentID, tab: m.tab, placementID: m.placementID} : undefined;
  }
  private async newTab(ctx: Context, input: NewTab, title: string): Promise<StoredScript> {
    return this.#scripts.createIn(ctx, {...input, title, body: input.body ?? ""}, await freshID(ctx));
  }
  create(input: NewTab & {title: string; tabTitle?: string}): Promise<DocumentView> {
    return this.change(async ctx => {
      const id = await freshID(ctx);
      await ensureSeed(ctx, id);
      const tab = await this.newTab(ctx, input, normalizeTitle(input.tabTitle ?? "Tab 1", "Untitled tab"));
      await append(ctx, {action: "create", documentID: id, title: normalizeTitle(input.title, "Untitled speech"),
        scriptIDs: [tab.script.id]});
      return doc(await project(ctx), id).view;
    });
  }
  addTab(documentID: UUID, input: NewTab = {}): Promise<StoredScript> {
    return this.change(async (ctx,p) => {
      const d = doc(p, documentID);
      const tab = await this.newTab(ctx, input, normalizeTitle(input.title ?? "", "Tab " + (d.members.length+1)));
      const id = await freshID(ctx);
      await append(ctx, {action: "addTab", documentID: d.view.id, scriptID: tab.script.id,
        order: [...refs(d.members), {scriptID: tab.script.id, placementID: id}]}, id);
      return tab;
    });
  }
  renameDocument(documentID: UUID, title: string): Promise<void> {
    return this.change(async (ctx,p) => {
      const d = doc(p, documentID);
      const name = normalizeTitle(title, "Untitled speech");
      if (d.view.title !== name) await append(ctx, {action: "renameDocument", documentID: d.view.id, title: name});
    });
  }
  renameTab(scriptID: UUID, title: string): Promise<void> {
    return this.change(async (ctx,p) => {
      const m = member(p, scriptID);
      const name = normalizeTitle(title, "Untitled tab");
      if (m.tab!.script.title !== name) {
        await ensureSeed(ctx,m.documentID);
        await append(ctx, {action: "renameTab", scriptID: m.scriptID, title: name});
      }
    });
  }
  /** App-facing script edits. The resolved title is an operation, never part of a body update. */
  updateTab(scriptID: UUID, fields: NewTab): Promise<StoredScript> {
    return this.change((ctx,p)=>this.updateTabIn(ctx,p,scriptID,fields));
  }
  private async updateTabIn(ctx: Context,p: Projection,scriptID: UUID,{title,...fields}: NewTab): Promise<StoredScript> {
      const m = member(p,scriptID);
      if (title !== undefined) {
        const name = normalizeTitle(title,"Untitled tab");
        if (m.tab!.script.title !== name) {
          await ensureSeed(ctx,m.documentID);
          await append(ctx,{action:"renameTab",scriptID:m.scriptID,title:name});
        }
      }
      if (Object.values(fields).some(v=>v!==undefined)) await this.#scripts.updateIn(ctx,m.scriptID,fields);
      return member(await project(ctx),m.scriptID).tab!;
  }
  /** Staging/discarding is allowed even while the document projection is masked or corrupt. */
  private async changeDraft(body: (ctx: Context)=>Promise<void>): Promise<void> {
    try {
      await this.database.withContext(["documentDraft"],"readwrite",body);
      await this.refresh();
    } catch (error) {
      if (error instanceof DocumentError) throw error;
      throw new DocumentError("persistenceFailed",error instanceof Error ? error.name : undefined);
    }
  }
  stageDraft(scriptID: UUID,fields: NewTab): Promise<void> {
    const id = parseUUID(scriptID);
    if (!id) return Promise.reject(new DocumentError("notFound"));
    const patch = Object.fromEntries(Object.entries(fields).filter(([,value])=>value!==undefined));
    if (!Object.keys(patch).length) return Promise.resolve();
    return this.changeDraft(async ctx=>{
      const previous = await ctx.get("documentDraft",id);
      await ctx.put("documentDraft",{id,version:newUUID(),fields:{...previous?.fields,...patch}});
    });
  }
  discardDraft(scriptID: UUID,version: UUID): Promise<void> {
    return this.changeDraft(async ctx=>{
      const draft = await ctx.get("documentDraft",scriptID);
      if (!draft || draft.version!==version) throw new DocumentError("staleDraft");
      await ctx.delete("documentDraft",scriptID);
    });
  }
  /** Commit script edits and consume the exact observed draft in one transaction. No crash window
   * between saving and clearing, and no newer draft can be cleared by a stale browser context. */
  saveDraft(scriptID: UUID,version: UUID): Promise<StoredScript> {
    return this.change(async (ctx,p)=>{
      const draft = await ctx.get("documentDraft",scriptID);
      if (!draft || draft.version!==version) throw new DocumentError("staleDraft");
      const saved = await this.updateTabIn(ctx,p,scriptID,draft.fields);
      await ctx.delete("documentDraft",scriptID);
      return saved;
    },true);
  }
  reorderTabs(documentID: UUID, scriptIDs: UUID[]): Promise<void> {
    return this.change(async (ctx,p) => {
      const d = doc(p, documentID);
      const current = d.view.tabs.map(t => t.script.id);
      const ids = permutation(scriptIDs, current, d.view);
      if (equal(ids,current)) return;
      const ordered = [...ids.map(id => p.members.get(id)!), ...d.members.filter(m => !ids.includes(m.scriptID))];
      await append(ctx, {action: "reorderTabs", documentID: d.view.id, order: refs(ordered)});
    });
  }
  reorderDocuments(documentIDs: UUID[], {includeArchived = false}: {includeArchived?: boolean} = {}): Promise<void> {
    return this.change(async (ctx,p) => {
      const current = live(p,includeArchived).map(d => d.view.id);
      const ids = permutation(documentIDs, current, live(p,includeArchived).map(d => d.view));
      if (equal(ids,current)) return;
      await append(ctx,{action:"reorderDocuments", documentIDs:[...ids,...p.documents.map(d=>d.view.id).filter(id=>!ids.includes(id))]});
    });
  }
  moveTab(scriptID: UUID, fromDocumentID: UUID, toDocumentID: UUID, beforeScriptID?: UUID): Promise<void> {
    return this.change(async (ctx,p) => {
      const m = member(p, scriptID);
      const observed = findDoc(p,fromDocumentID);
      if (m.documentID !== observed?.view.id) throw new DocumentError("staleOwner", {documentID:m.documentID});
      const source = doc(p,observed.view.id), target = doc(p,toDocumentID);
      const anchor = beforeScriptID === undefined ? undefined : parseUUID(beforeScriptID);
      if (beforeScriptID !== undefined && (!anchor || anchor === m.scriptID || !target.view.tabs.some(t => t.script.id === anchor)))
        throw new DocumentError("staleOrder", target.view);
      if (source.view.id === target.view.id && !anchor) return;
      if (source.view.id === target.view.id) {
        const liveIDs = target.view.tabs.map(t=>t.script.id);
        const reordered = liveIDs.filter(id=>id!==m.scriptID);
        reordered.splice(reordered.indexOf(anchor!),0,m.scriptID);
        if (!equal(reordered,liveIDs)) await append(ctx,{action:"reorderTabs",documentID:target.view.id,
          order:refs([...reordered.map(id=>p.members.get(id)!),...target.members.filter(t=>!liveIDs.includes(t.scriptID))])});
        return;
      }
      const targetMembers = target.members.filter(t => t.scriptID !== m.scriptID);
      const index = anchor ? targetMembers.findIndex(t=>t.scriptID===anchor) : targetMembers.length;
      const id = await freshID(ctx);
      const order = refs(targetMembers);
      order.splice(index,0,{scriptID:m.scriptID,placementID:id});
      await append(ctx,{action:"moveTab",scriptID:m.scriptID,fromDocumentID:source.view.id,documentID:target.view.id,order},id);
    });
  }
  deleteDocument(documentID: UUID): Promise<UndoToken> {
    return this.change(async (ctx,p) => {
      const d = doc(p,documentID,true);
      if (!d.visible && !d.deletes.length) throw new DocumentError("deleted");
      const op = d.deletes.at(-1) ?? await append(ctx,{action:"deleteDocument",documentID:d.view.id});
      return {kind:"document",targetID:d.view.id,deleteID:op.id};
    });
  }
  deleteTab(scriptID: UUID): Promise<UndoToken> {
    return this.change(async (ctx,p) => {
      const m = member(p,scriptID,true);
      const existing = m.deletes.at(-1);
      if (existing) return {kind:"tab",targetID:m.scriptID,deleteID:existing.id};
      member(p,scriptID);
      await ensureSeed(ctx,m.documentID);
      const op = await append(ctx,{action:"deleteTab",scriptID:m.scriptID});
      return {kind:"tab",targetID:m.scriptID,deleteID:op.id};
    });
  }
  private undoIDs(p: Projection, kind: "document" | "tab", target: UUID, active: Op[], requested?: UUID[]): UUID[] {
    if (requested === undefined) return active.map(op=>op.id);
    const ids = [...new Set(requested.map(id=>parseUUID(id) ?? id))];
    for (const id of ids) {
      const payload = p.ops.find(op=>op.id===id)?.payload;
      if (!(kind==="document" ? payload?.action==="deleteDocument" && payload.documentID===target
        : payload?.action==="deleteTab" && payload.scriptID===target)) throw new DocumentError("invalidUndo");
    }
    return ids.filter(id=>active.some(op=>op.id===id));
  }
  restoreDocument(documentID: UUID, deleteIDs?: UUID[]): Promise<RestoreResult> {
    return this.change(async (ctx,p) => {
      const d = doc(p,documentID,true);
      const ids = this.undoIDs(p,"document",d.view.id,d.deletes,deleteIDs);
      if (ids.length) await append(ctx,{action:"restoreDocument",documentID:d.view.id,deleteIDs:ids});
      const current = doc(await project(ctx),d.view.id,true);
      return {remainingDeleteIDs:current.deletes.map(op=>op.id),visible:current.visible};
    });
  }
  restoreTab(scriptID: UUID, deleteIDs?: UUID[]): Promise<RestoreResult> {
    return this.change(async (ctx,p) => {
      const m = member(p,scriptID,true);
      const ids = this.undoIDs(p,"tab",m.scriptID,m.deletes,deleteIDs);
      if (ids.length) await append(ctx,{action:"restoreTab",scriptID:m.scriptID,deleteIDs:ids});
      return this.tabRestoreResult(await project(ctx),m.scriptID);
    });
  }
  private tabRestoreResult(p: Projection,id: UUID): RestoreResult {
    const m = member(p,id,true);
    return {remainingDeleteIDs:m.deletes.map(op=>op.id),visible:!!m.tab && !m.tab.deletedAt && !m.deletes.length && !!findDoc(p,m.documentID)?.visible};
  }
  restoreLegacyTab(scriptID: UUID, expectedDeletedAt: Date): Promise<RestoreResult> {
    return this.change(async (ctx,p) => {
      const m = member(p,scriptID,true);
      const record = await ctx.get("script",m.scriptID);
      if (!record || record.deletedAt?.getTime() !== expectedDeletedAt.getTime()) throw new DocumentError("invalidUndo");
      record.deletedAt = undefined;
      touch(record);
      await ctx.put("script",record);
      return this.tabRestoreResult(await project(ctx),m.scriptID);
    });
  }
  /** Removes a speech or tab in Recently deleted for good, on every device. Its text and drafts are erased, and its
   *  scripts keep a tombstone dated when it was deleted, so the recording clean-up counts them as deleted since then. */
  removeForGood(kind: "document" | "tab", id: UUID): Promise<void> {
    return this.change(async (ctx, p) => {
      const target = parseUUID(id) ?? id;
      const item = kind === "document"
        ? removableDocuments(p, Infinity).find(d => d.view.id === target)
        : removableTabs(p, Infinity).find(m => m.scriptID === target);
      if (!item) throw new DocumentError("notFound");
      await ("view" in item ? eraseDocument(ctx, item) : eraseTab(ctx, item));
    }, true);
  }
  /** Removes for good everything deleted at least `days` days before `now`. Returns how many speeches and tabs. */
  removeExpired(now: Date, days = 30): Promise<number> {
    const cutoff = now.getTime() - days * 86_400_000;
    return this.change(async (ctx, p) => {
      const documents = removableDocuments(p, cutoff), tabs = removableTabs(p, cutoff);
      for (const d of documents) await eraseDocument(ctx, d);
      for (const m of tabs) await eraseTab(ctx, m);
      return documents.length + tabs.length;
    }, true);
  }
  async deletedDocuments(): Promise<DeletedDocumentView[]> { return deletedDocuments(await this.read()); }
  async deletedTabs(): Promise<DeletedTabView[]> { return deletedTabs(await this.read()); }
  setArchived(documentID: UUID, archived: boolean): Promise<void> {
    return this.change(async (ctx,p) => {
      const d = doc(p,documentID);
      if (d.explicitArchive!==archived) await append(ctx,{action:"setArchived",documentID:d.view.id,archived});
    });
  }
  duplicate(documentID: UUID): Promise<DocumentView> {
    return this.change(async (ctx,p) => {
      const d = doc(p,documentID);
      if (d.members.some(m=>!m.tab)) throw new DocumentError("pendingData");
      const id = await freshID(ctx);
      await ensureSeed(ctx,id);
      const scriptIDs: UUID[] = [];
      for (const {script} of d.view.tabs) {
        const tab = await this.newTab(ctx,{body:script.body,language:script.language,locale:script.localeIdentifier,strictness:script.strictness},script.title);
        scriptIDs.push(tab.script.id);
      }
      await append(ctx,{action:"create",documentID:id,title:copyTitle(d.view.title,p),scriptIDs,duplicateOf:d.view.id});
      return doc(await project(ctx),id).view;
    });
  }
  async recoveryEntries(): Promise<MigrationRecoveryEntry[]> { return (await this.read()).recovery; }
  recoverGroup(entryID: UUID,input: {title?: string; scriptIDs: UUID[]}): Promise<DocumentView> {
    return this.change(async (ctx,p) => {
      if (!p.recovery.some(e=>e.id===entryID)) throw new DocumentError("notFound");
      const ids = input.scriptIDs.map(id=>parseUUID(id) ?? id);
      if (!ids.length || new Set(ids).size!==ids.length) throw new DocumentError("invalidOrder");
      const selected = ids.map(id=>member(p,id));
      const id = await freshID(ctx);
      // Rename promotes the empty identity; move each selected tab in the same transaction.
      await ensureSeed(ctx,id);
      await append(ctx,{action:"renameDocument",documentID:id,title:normalizeTitle(input.title??"","Recovered speech")});
      for (const m of selected) await append(ctx,{action:"moveTab",scriptID:m.scriptID,fromDocumentID:m.documentID,documentID:id});
      return doc(await project(ctx),id).view;
    });
  }
}
