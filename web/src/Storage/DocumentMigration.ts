import { parseUUID, type UUID } from "../Support/UUID.ts";
import { canonicalJSON, deterministicID, digest, epoch, maxTitleLength, maxSourceIDLength, maxDocumentMembers, type DocumentOpPayload } from "./DocumentRecords.ts";
import { recoveryEntry, type MigrationRecoveryEntry } from "./DocumentProjection.ts";
import type { Context } from "./Schema.ts";

export async function ensureSeed(context: Context, id: UUID): Promise<void> {
  if (!await context.get("document", id)) {
    await context.put("document", { id, updatedAt: new Date(epoch), payload: { schemaVersion: 1 }, needsUpload: true });
  }
}
async function importOp(context: Context, payload: DocumentOpPayload, recovery: MigrationRecoveryEntry[]): Promise<void> {
  const id = deterministicID("dgn.document." + payload.action + ".v1", payload);
  const existing = await context.get("documentop", id);
  if (!existing) await context.put("documentop", { id, updatedAt: new Date(epoch), payload, needsUpload: true });
  else if (canonicalJSON(existing.payload) !== canonicalJSON(payload) || existing.updatedAt.getTime() !== 0) {
    const variants = [...new Set([...(existing.conflicting ?? []), canonicalJSON(existing.payload), canonicalJSON(payload)])];
    await context.put("documentop", { ...existing, conflicting: variants });
    recovery.push(recoveryEntry("importHashCollision", { id, variants }));
  }
}
export async function migrateDocuments(context: Context, raw: string | null): Promise<void> {
  const key = raw === null ? "no-source" : digest(raw);
  if (await context.get("documentMigration", key)) return;
  const recovery: MigrationRecoveryEntry[] = [];
  const aliases: Record<string, UUID | null> = Object.create(null) as Record<string, UUID | null>;
  // Keep the exact input in the same transaction as its deterministic operations.
  await context.put("documentMigration", { key, raw: raw ?? "", entries: [] });
  const scripts = await context.all("script");
  const knownScripts = new Map(scripts.map(s => [s.id, s]));
  const oldOps = await context.all("documentop");
  const explicitDocs = new Set(oldOps.flatMap(op => op.payload.action === "create" ? [op.payload.documentID] : []));
  const oldImports = new Set(oldOps.flatMap(op => op.payload.action === "importGroup" ? [op.payload.documentID] : []));
  const otherPromoted = new Set(oldOps.flatMap(({payload:p}) => "documentID" in p && !oldImports.has(p.documentID) &&
    !knownScripts.has(p.documentID) && ["renameDocument","setArchived","moveTab","addTab","deleteDocument"].includes(p.action)
    ? [p.documentID] : []));
  const claimed = new Set<UUID>();
  const order = new Map<UUID, number>();
  let parsed: unknown = [];
  if (raw !== null) {
    try { parsed = JSON.parse(raw); }
    catch { recovery.push(recoveryEntry("malformedJSON", { key })); }
  }
  if (!Array.isArray(parsed)) {
    recovery.push(recoveryEntry("invalidRoot", { key }));
    parsed = [];
  }
  // Duplicate legacy entries are fragments of the same group. A self-member in
  // any valid fragment establishes that this is the script's promoted identity.
  const selfGroups = new Set<UUID>();
  for (const value of parsed as unknown[]) {
    if (typeof value !== "object" || value === null || !("id" in value) || typeof value.id !== "string" ||
        !("title" in value) || typeof value.title !== "string" || value.title.length > maxTitleLength ||
        !("tabIDs" in value) || !Array.isArray(value.tabIDs) || value.tabIDs.length > maxDocumentMembers) continue;
    const id = parseUUID(value.id);
    if (id && value.tabIDs.some(v=>typeof v === "string" && parseUUID(v) === id)) selfGroups.add(id);
  }
  for (const op of oldOps) if (op.payload.action === "importGroup" &&
      op.payload.scriptIDs.includes(op.payload.documentID)) selfGroups.add(op.payload.documentID);
  for (const value of parsed as unknown[]) {
    if (typeof value !== "object" || value === null || !("id" in value) || typeof value.id !== "string" ||
        !("title" in value) || typeof value.title !== "string" || !("tabIDs" in value) || !Array.isArray(value.tabIDs)) {
      recovery.push(recoveryEntry("invalidEntry", value));
      continue;
    }
    const originalID = parseUUID(value.id) ?? value.id;
    if (originalID.length > maxSourceIDLength || value.title.length > maxTitleLength || value.tabIDs.length > maxDocumentMembers) {
      recovery.push(recoveryEntry("overlongEntry", value));
      continue;
    }
    const scriptIDs: UUID[] = [];
    for (const candidate of value.tabIDs as unknown[]) {
      const id = typeof candidate === "string" ? parseUUID(candidate) : undefined;
      if (!id || scriptIDs.includes(id)) {
        recovery.push(recoveryEntry("invalidOrDuplicateMember", { entry: value, member: candidate }));
        continue;
      }
      scriptIDs.push(id);
    }
    if (!scriptIDs.length) {
      recovery.push(recoveryEntry("emptyGroup", value));
      continue;
    }
    const title = value.title.trim() ? value.title : "Untitled speech";
    let documentID = parseUUID(originalID);
    if (!documentID || (knownScripts.has(documentID) && !selfGroups.has(documentID)) || explicitDocs.has(documentID) || otherPromoted.has(documentID)) {
      documentID = deterministicID("dgn.document.remap.v1", { sourceEntryID: originalID, title, scriptIDs });
      if (knownScripts.has(documentID) || explicitDocs.has(documentID) || otherPromoted.has(documentID)) {
        recovery.push(recoveryEntry("remapCollision", value));
        continue;
      }
      if (Object.hasOwn(aliases, originalID) && aliases[originalID] !== documentID) {
        recovery.push(recoveryEntry("ambiguousAlias", { sourceEntryID: originalID, ids: [aliases[originalID], documentID] }));
        aliases[originalID] = null;
      } else aliases[originalID] = documentID;
      recovery.push(recoveryEntry("remappedGroup", { sourceEntryID: originalID, documentID, original: value }));
    }
    await ensureSeed(context, documentID);
    await importOp(context, { schemaVersion: 1, action: "importGroup", documentID, title, scriptIDs, sourceEntryID: originalID }, recovery);
    for (const id of scriptIDs) claimed.add(id);
    const first = Math.min(Infinity, ...scriptIDs.map(id => knownScripts.get(id)?.sortOrder ?? Infinity));
    order.set(documentID, Math.min(order.get(documentID) ?? Infinity, first));
  }
  for (const script of scripts) if (!claimed.has(script.id)) {
    // A standalone can be represented without an operation. Seed bytes are invariant across devices.
    await ensureSeed(context, script.id);
    if (!order.has(script.id)) order.set(script.id, script.sortOrder);
  }
  if (order.size) {
    const documentIDs = [...order.keys()].sort((a,b) => (order.get(a)! - order.get(b)!) || (a < b ? -1 : a > b ? 1 : 0));
    if (documentIDs.length <= maxDocumentMembers)
      await importOp(context, { schemaVersion: 1, action: "importHomeOrder", documentIDs }, recovery);
    else recovery.push(recoveryEntry("overlongHomeOrder",{documentIDs}));
  }
  await context.put("documentMigration", { key, raw: raw ?? "", entries: recovery, aliases });
}
