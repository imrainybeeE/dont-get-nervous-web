// The projection is a pure fold over immutable operations. Neither delivery order nor Drive file IDs matter.
import type { UUID } from "../Support/UUID.ts";
import type { JSONValue } from "../Support/JSONCoding.ts";
import { ascii, compareOps, decodeDocumentOp, deterministicID, type DocumentOpPayload, type PlacementRef } from "./DocumentRecords.ts";
import type { Context, StoreRecords } from "./Schema.ts";
import { stored } from "./ScriptRepository.ts";
import type { StoredScript } from "./Values.ts";

export type Op = StoreRecords["documentop"];
export interface DocumentView {
  id: UUID;
  title: string;
  createdAt: Date;
  updatedAt: Date;
  sortOrder: number;
  archived: boolean;
  archivedAt?: Date;
  deletedAt?: Date;
  tabs: StoredScript[];
  pendingTabIDs: UUID[];
  deletedTabCount: number;
  /** The readable projection excludes conflicting operations. Edits require recovery first. */
  recoveryRequired: boolean;
  recoveryEntryIDs: UUID[];
}
export interface UndoToken { kind: "document" | "tab"; targetID: UUID; deleteID: UUID }
export interface RestoreResult { remainingDeleteIDs: UUID[]; visible: boolean }
export interface DeletedDocumentView { document: DocumentView; deleteIDs: UUID[] }
export interface DeletedTabView {
  scriptID: UUID; documentID: UUID; tab?: StoredScript; deleteIDs: UUID[]; legacyDeletedAt?: Date; parentDeleted: boolean;
}
export interface MigrationRecoveryEntry {
  id: UUID;
  reason: string;
  evidence: unknown;
}
export interface Member extends PlacementRef {
  documentID: UUID;
  assignment?: Op;
  tab?: StoredScript;
  deletes: Op[];
}
export interface ProjectedDocument {
  view: DocumentView;
  members: Member[];
  deletes: Op[];
  explicitArchive?: boolean;
  visible: boolean;
}
export interface Projection {
  documents: ProjectedDocument[];
  members: Map<UUID, Member>;
  ops: Op[];
  recovery: MigrationRecoveryEntry[];
  aliases: Map<string, UUID | undefined>;
  corrupt: boolean;
  pendingSync: number;
  revision: number;
}
export const projectionStores = ["script", "settings", "document", "documentop", "documentState", "documentMigration"] as const;
export function recoveryEntry(reason: string, evidence: unknown): MigrationRecoveryEntry {
  return { id: deterministicID("dgn.document.recovery.v1", { reason, evidence }), reason, evidence };
}
/** Sync preserves full envelopes; local migration preserves payloads. Both can name
 * different documents or tabs, so attribute every variant, never just the first one. */
function conflictPayloads(op: Op): DocumentOpPayload[] {
  const payloads = [op.payload];
  for (const variant of op.conflicting ?? []) {
    try {
      const value: JSONValue = JSON.parse(variant);
      payloads.push(decodeDocumentOp(value && typeof value === "object" && !Array.isArray(value) && "payload" in value
        ? value.payload : value));
    } catch {
      // Keep undecodable evidence as-is; the stored operation still has a validated payload.
    }
  }
  return payloads;
}
function ordered<T>(a: T[], ids: UUID[], id: (x: T) => UUID): T[] {
  const byID = new Map(a.map(x => [id(x), x]));
  const result: T[] = [];
  for (const key of ids) {
    const value = byID.get(key);
    if (value !== undefined) { result.push(value); byID.delete(key); }
  }
  return [...result, ...byID.values()];
}
function activeDeletes(ops: Op[], kind: "document" | "tab", recovery: MigrationRecoveryEntry[]): Map<UUID, Op[]> {
  const result = new Map<UUID, Op[]>();
  const byID = new Map(ops.map(op => [op.id, op]));
  const cancelled = new Set<UUID>();
  for (const op of ops) {
    const p = op.payload;
    if ((kind === "document" && p.action === "restoreDocument") || (kind === "tab" && p.action === "restoreTab")) {
      const matches = (candidate: Op): boolean => {
        const d = candidate.payload;
        return compareOps(candidate, op) < 0 && (p.action === "restoreDocument"
          ? d.action === "deleteDocument" && d.documentID === p.documentID
          : d.action === "deleteTab" && d.scriptID === p.scriptID);
      };
      if (p.deleteIDs.some(id => byID.has(id) && !matches(byID.get(id)!))) {
        recovery.push(recoveryEntry("invalidUndo", { opID: op.id, payload: p }));
        continue;
      }
      if (p.deleteIDs.some(id => !byID.has(id))) {
        recovery.push(recoveryEntry("pendingUndo", {opID:op.id,payload:p}));
        continue;
      }
      for (const id of p.deleteIDs) if (byID.has(id)) cancelled.add(id);
    }
  }
  for (const op of ops) {
    const p = op.payload;
    const id = kind === "document" && p.action === "deleteDocument" ? p.documentID
      : kind === "tab" && p.action === "deleteTab" ? p.scriptID : undefined;
    if (id && !cancelled.has(op.id)) {
      const list = result.get(id) ?? [];
      list.push(op);
      result.set(id, list);
    }
  }
  return result;
}
// Projecting replays the whole document log, and several views read each change at the same revision, so a connection
// keeps its latest projection while the revision stands. Never after this transaction's own writes: the revision moves
// only when it commits. Projections are read-only to every caller.
const latest = new WeakMap<IDBDatabase, Projection>();
export async function project(context: Context): Promise<Projection> {
  const database = context.transaction.db;
  if (!context.projectionChanged) {
    const cached = latest.get(database);
    if (cached && cached.revision === ((await context.get("documentState", "revision"))?.value ?? 0)) return cached;
  }
  const projection = await replay(context);
  if (!context.projectionChanged) latest.set(database, projection);
  return projection;
}
async function replay(context: Context): Promise<Projection> {
  const scripts = await context.all("script");
  const settings = new Map((await context.all("settings")).map(r => [r.id, r]));
  const seeds = await context.all("document");
  const records = await context.all("documentop");
  const migrations = await context.all("documentMigration");
  const revision = (await context.get("documentState", "revision"))?.value ?? 0;
  const recovery: MigrationRecoveryEntry[] = [];
  const aliases = new Map<string, UUID | undefined>();
  for (const migration of migrations) {
    for (const entry of migration.entries) {
      const e = entry as MigrationRecoveryEntry;
      recovery.push(e.reason === "malformedJSON" || e.reason === "invalidRoot"
        ? {...e,evidence:{source:e.evidence,raw:migration.raw}} : e);
    }
    for (const [alias, id] of Object.entries(migration.aliases ?? {})) {
      if (id === null || aliases.has(alias) && aliases.get(alias) !== id) aliases.set(alias, undefined);
      else aliases.set(alias, id);
    }
  }
  const conflicts: { entry: MigrationRecoveryEntry; payloads: DocumentOpPayload[] }[] = [];
  for (const op of records) if (op.conflicting?.length) {
    const entry = recoveryEntry("corruptRecord", { opID: op.id, variants: [...new Set(op.conflicting)].sort(ascii) });
    recovery.push(entry);
    conflicts.push({entry, payloads: conflictPayloads(op)});
  }
  const usable = records.filter(op => !op.conflicting?.length).sort(compareOps);
  const explicitCreates = new Map<UUID, Op[]>();
  for (const op of usable) if (op.payload.action === "create") {
    const list = explicitCreates.get(op.payload.documentID) ?? [];
    list.push(op);
    explicitCreates.set(op.payload.documentID, list);
  }
  const conflictingCreates = new Set<UUID>();
  for (const [id, list] of explicitCreates) if (list.length > 1 || scripts.some(s => s.id === id)) {
    for (const op of list) conflictingCreates.add(op.id);
    // Upload state and Drive file IDs are device-local. The recovery identity
    // must depend only on the immutable operations, not on sync bookkeeping.
    const entry = recoveryEntry("explicitIdentityCollision", {documentID:id, operations:list.map(({id,updatedAt,payload}) =>
      ({id,updatedAt,payload}))});
    recovery.push(entry);
    conflicts.push({entry, payloads: list.map(op => op.payload)});
  }
  const ops = usable.filter(op => !conflictingCreates.has(op.id));
  const docDeletes = activeDeletes(ops, "document", recovery);
  const tabDeletes = activeDeletes(ops, "tab", recovery);
  const members = new Map<UUID, Member>();
  const scriptByID = new Map(scripts.map(s => [s.id, s]));
  const titles = new Map<UUID, Op>();
  const tabTitles = new Map<UUID, Op>();
  const orders = new Map<UUID, {refs: PlacementRef[]; op: Op}>();
  const archives = new Map<UUID, Op>();
  const created = new Map<UUID, Op>();
  const promoted = new Set<UUID>();
  const imports = new Map<UUID, Op[]>();
  const promotedAt = new Map<UUID, Date>();
  const promote = (id: UUID, op: Op) => {
    promoted.add(id);
    if (!promotedAt.has(id)) promotedAt.set(id, op.updatedAt);
  };
  let homeOrder: UUID[] = [];
  let homeOrderOp: Op | undefined;
  // A late legacy script cannot take over an unrelated imported identity.
  const importedIdentities = new Set(ops.filter(op => op.payload.action === "importGroup").flatMap(op =>
    op.payload.action === "importGroup" ? [op.payload.documentID] : []));
  const importedSelf = new Set(ops.flatMap(op => op.payload.action === "importGroup" && op.payload.scriptIDs.includes(op.payload.documentID)
    ? [op.payload.documentID] : []));
  for (const script of scripts) {
    let owner = script.id;
    if (importedIdentities.has(owner) && !importedSelf.has(owner)) {
      owner = deterministicID("dgn.document.collisionFallback.v1", script.id);
      recovery.push(recoveryEntry("lateLegacyCollision", { scriptID: script.id, documentID: owner }));
    }
    members.set(script.id, { scriptID: script.id, documentID: owner, placementID: script.id,
      tab: stored(script, settings.get(script.id)), deletes: tabDeletes.get(script.id) ?? [] });
  }
  const assign = (id: UUID, documentID: UUID, op: Op) => {
    const member = members.get(id);
    members.set(id, { scriptID: id, documentID, placementID: op.id, assignment: op,
      tab: member?.tab, deletes: tabDeletes.get(id) ?? [] });
  };
  for (const op of ops) {
    const p = op.payload;
    if ("scriptID" in p && !members.has(p.scriptID)) {
      // A tab-level operation can arrive before the legacy script it names.
      members.set(p.scriptID,{scriptID:p.scriptID,documentID:p.scriptID,placementID:p.scriptID,deletes:tabDeletes.get(p.scriptID)??[]});
    }
    switch (p.action) {
      case "create":
      case "importGroup":
        for (const id of p.scriptIDs) assign(id, p.documentID, op);
        orders.set(p.documentID, {refs:p.scriptIDs.map(scriptID => ({scriptID, placementID: op.id})),op});
        titles.set(p.documentID, op);
        if (p.action === "create") { promote(p.documentID,op); created.set(p.documentID, op); }
        else {
          const groups = imports.get(p.documentID) ?? [];
          groups.push(op);
          imports.set(p.documentID, groups);
        }
        break;
      case "moveTab":
      case "addTab":
        assign(p.scriptID, p.documentID, op);
        promote(p.documentID,op);
        if (p.order) orders.set(p.documentID, {refs:p.order,op});
        break;
      case "renameDocument": promote(p.documentID,op); titles.set(p.documentID, op); break;
      case "renameTab": tabTitles.set(p.scriptID, op); break;
      case "reorderTabs": orders.set(p.documentID, {refs:p.order,op}); break;
      case "setArchived": promote(p.documentID,op); archives.set(p.documentID, op); break;
      case "deleteDocument": promote(p.documentID,op); break;
      case "importHomeOrder":
      case "reorderDocuments": homeOrder = p.documentIDs; homeOrderOp = op; break;
    }
  }
  for (const op of ops) {
    const p = op.payload;
    if (p.action === "importGroup") {
      if ((imports.get(p.documentID)?.length ?? 0) > 1 || p.scriptIDs.some(id => members.get(id)?.documentID !== p.documentID)) {
        recovery.push(recoveryEntry("competingImport", { opID: op.id, payload: p }));
      }
    }
  }
  for (const member of members.values()) {
    const rename = tabTitles.get(member.scriptID);
    if (member.tab && rename?.payload.action === "renameTab") member.tab.script.title = rename.payload.title;
    if (!member.tab) recovery.push(recoveryEntry("pendingScript", { scriptID: member.scriptID, documentID: member.documentID }));
  }
  // A quarantined assignment may have left its tab under another owner (including
  // its legacy singleton). Protect that owner as well as every named destination.
  // Home ordering is presentation only and can be replaced by a new valid order.
  const affected = new Map<UUID, Set<UUID>>();
  for (const {entry, payloads} of conflicts) {
    const mark = (id: UUID) => {
      const entries = affected.get(id) ?? new Set<UUID>();
      entries.add(entry.id);
      affected.set(id, entries);
    };
    const markTab = (id: UUID) => {
      const owner = members.get(id)?.documentID;
      if (owner) mark(owner);
    };
    for (const p of payloads) {
      if ("documentID" in p) mark(p.documentID);
      if ("fromDocumentID" in p) mark(p.fromDocumentID);
      if ("scriptID" in p) markTab(p.scriptID);
      if ("scriptIDs" in p) for (const id of p.scriptIDs) markTab(id);
    }
  }
  const documentIDs = new Set([...promoted, ...Array.from(members.values(), m => m.documentID), ...affected.keys()]);
  const documents: ProjectedDocument[] = [];
  for (const id of documentIDs) {
    const owned = [...members.values()].filter(m => m.documentID === id).sort((a, b) =>
      (a.assignment && b.assignment ? compareOps(a.assignment, b.assignment) : Number(!!a.assignment) - Number(!!b.assignment))
      || ascii(a.scriptID, b.scriptID));
    const preferred = (orders.get(id)?.refs ?? []).filter(r => members.get(r.scriptID)?.placementID === r.placementID);
    const sorted = ordered(owned, preferred.map(r => r.scriptID), m => m.scriptID);
    const tabs = sorted.filter(m => m.tab && !m.tab.deletedAt && !m.deletes.length).map(m => m.tab!);
    const pending = sorted.filter(m => !m.tab && !m.deletes.length).map(m => m.scriptID);
    const hasPending = sorted.some(m => !m.tab);
    const deletedTabCount = sorted.filter(m => m.tab?.deletedAt || m.deletes.length).length;
    const deletion = docDeletes.get(id) ?? [];
    const archive = archives.get(id);
    const explicitArchive = archive?.payload.action === "setArchived" ? archive.payload.archived : undefined;
    const inherited = tabs.length && !hasPending && tabs.every(t => t.archivedAt)
      ? new Date(Math.max(...tabs.map(t => t.archivedAt!.getTime()))) : undefined;
    const archivedAt = explicitArchive === undefined ? inherited : explicitArchive ? archive!.updatedAt : undefined;
    const title = titles.get(id)?.payload;
    const creation = created.get(id)?.payload;
    const available = sorted.flatMap(m => m.tab ? [m.tab.createdAt.getTime()] : []);
    const legacy = scriptByID.get(id) ?? scriptByID.get(sorted.find(m => !m.assignment)?.scriptID ?? "");
    const createdAt = creation?.action === "create" ? new Date(creation.createdAt)
      : imports.has(id) ? new Date(available.length ? Math.min(...available) : 0)
      : legacy?.createdAt ?? promotedAt.get(id) ?? new Date(available.length ? Math.min(...available) : 0);
    const updatedAt = new Date(Math.max(createdAt.getTime(),
      ...[titles.get(id),orders.get(id)?.op,archive,created.get(id),homeOrder.includes(id)?homeOrderOp:undefined]
        .map(op=>op?.updatedAt.getTime()??0),
      ...tabs.map(t => t.updatedAt.getTime()), ...deletion.map(d => d.updatedAt.getTime()),
      ...sorted.flatMap(m => [m.assignment?.updatedAt.getTime()??0,tabTitles.get(m.scriptID)?.updatedAt.getTime() ?? 0, ...m.deletes.map(d => d.updatedAt.getTime())])));
    const view: DocumentView = {
      id, title: title && "title" in title ? title.title : legacy?.title ?? "Untitled speech",
      createdAt, updatedAt, sortOrder: 0, archived: archivedAt !== undefined, archivedAt,
      deletedAt: deletion.at(-1)?.updatedAt, tabs, pendingTabIDs: pending, deletedTabCount,
      recoveryRequired: affected.has(id), recoveryEntryIDs: [...(affected.get(id) ?? [])].sort(ascii),
    };
    documents.push({ view, members: sorted, deletes: deletion, explicitArchive, visible: !deletion.length && !removedForGood(sorted) &&
      (promoted.has(id) || imports.has(id) || tabs.length > 0 || pending.length > 0 || view.recoveryRequired) });
  }
  const sortedDocs = ordered(documents.sort((a, b) => a.view.createdAt.getTime() - b.view.createdAt.getTime() || ascii(a.view.id, b.view.id)),
    homeOrder, d => d.view.id);
  sortedDocs.forEach((d, i) => d.view.sortOrder = i);
  return { documents: sortedDocs, members, ops, recovery, aliases, corrupt: conflicts.length > 0, revision,
    pendingSync: [...seeds, ...records, ...scripts, ...settings.values()].filter(r => r.needsUpload).length };
}
/** A tab deleted for good keeps its delete and gets a tombstone on its script, with the text erased
 *  (DocumentRepository.removeForGood). Every app version reads both, so nothing new is synced. */
const removedTab = (m: Member) => m.deletes.length > 0 && !!m.tab?.deletedAt;
/** A speech is gone for good once every tab is, even if its own delete is undone later by a stale Undo or a device
 *  that hadn't synced. */
const removedForGood = (members: Member[]) => members.length > 0 && members.every(removedTab);
/** When a tab was deleted: by its own delete, or by an older tombstone on its script. */
export function tabDeletedAt(m: Member): number {
  return Math.max(m.tab?.deletedAt?.getTime() ?? -Infinity, m.deletes.at(-1)?.updatedAt.getTime() ?? -Infinity);
}
export function deletedDocuments(p: Projection): DeletedDocumentView[] {
  return p.documents.filter(d => d.deletes.length && !removedForGood(d.members)).sort((a,b) =>
    b.view.deletedAt!.getTime() - a.view.deletedAt!.getTime() || ascii(a.view.id, b.view.id))
    .map(d => ({ document: d.view, deleteIDs: d.deletes.map(op => op.id) }));
}
export function deletedTabs(p: Projection): DeletedTabView[] {
  const parents = new Set(p.documents.filter(d => d.deletes.length && !removedForGood(d.members)).map(d => d.view.id));
  return [...p.members.values()].filter(m => (m.deletes.length || m.tab?.deletedAt) && !removedTab(m))
    .sort((a,b) => tabDeletedAt(b) - tabDeletedAt(a) || ascii(a.scriptID,b.scriptID))
    .map(m => ({ scriptID: m.scriptID, documentID: m.documentID, tab: m.tab, deleteIDs: m.deletes.map(op => op.id),
      legacyDeletedAt: m.tab?.deletedAt, parentDeleted: parents.has(m.documentID) }));
}
