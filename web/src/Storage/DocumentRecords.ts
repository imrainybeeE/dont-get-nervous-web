// Immutable document metadata. Script contents and learning data keep their own wire formats.
import { sha256 } from "@noble/hashes/sha2.js";
import { asObject, asString, asArray, DecodingError, type JSONObject, type JSONValue } from "../Support/JSONCoding.ts";
import { parseUUID, type UUID } from "../Support/UUID.ts";

export interface DocumentPayload { schemaVersion: 1 }
export interface PlacementRef { scriptID: UUID; placementID: UUID }
type Actions =
  | { action: "create"; documentID: UUID; title: string; createdAt: string; scriptIDs: UUID[]; duplicateOf?: UUID }
  | { action: "addTab"; documentID: UUID; scriptID: UUID; order?: PlacementRef[] }
  | { action: "renameDocument"; documentID: UUID; title: string }
  | { action: "renameTab"; scriptID: UUID; title: string }
  | { action: "moveTab"; scriptID: UUID; fromDocumentID: UUID; documentID: UUID; order?: PlacementRef[] }
  | { action: "reorderTabs"; documentID: UUID; order: PlacementRef[] }
  | { action: "reorderDocuments"; documentIDs: UUID[] }
  | { action: "setArchived"; documentID: UUID; archived: boolean }
  | { action: "deleteDocument"; documentID: UUID }
  | { action: "restoreDocument"; documentID: UUID; deleteIDs: UUID[] }
  | { action: "deleteTab"; scriptID: UUID }
  | { action: "restoreTab"; scriptID: UUID; deleteIDs: UUID[] }
  | { action: "importGroup"; documentID: UUID; title: string; scriptIDs: UUID[]; sourceEntryID: string }
  | { action: "importHomeOrder"; documentIDs: UUID[] };
export type DocumentOpPayload = DocumentPayload & Actions;
export type DocumentAction = Actions;
export const epoch = "1970-01-01T00:00:00.000Z";
export const immutableKind = (kind: string): boolean => kind === "document" || kind === "documentop";
export function isImport(p: DocumentOpPayload): boolean { return p.action === "importGroup" || p.action === "importHomeOrder"; }
export function canonicalJSON(value: unknown): string {
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (value === undefined) return "null";
  if (Array.isArray(value)) return "[" + value.map(canonicalJSON).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => ascii(a, b))
      .map(([k, v]) => JSON.stringify(k) + ":" + canonicalJSON(v)).join(",") + "}";
  }
  return JSON.stringify(value);
}
export function ascii(a: string, b: string): number { return a < b ? -1 : a > b ? 1 : 0; }
export function digest(value: string): string {
  return Array.from(sha256(new TextEncoder().encode(value)), x => x.toString(16).padStart(2, "0")).join("");
}
export function deterministicID(domain: string, payload: unknown): UUID {
  const h = sha256(new TextEncoder().encode(domain + ":" + canonicalJSON(payload))).slice(0, 16);
  h[6] = (h[6]! & 15) | 80;
  h[8] = (h[8]! & 63) | 128;
  const hex = Array.from(h, x => x.toString(16).padStart(2, "0")).join("").toUpperCase();
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}
export function compareOps(a: {id: UUID; updatedAt: Date; payload: DocumentOpPayload}, b: typeof a): number {
  return Number(!isImport(a.payload)) - Number(!isImport(b.payload)) ||
    a.updatedAt.getTime() - b.updatedAt.getTime() || ascii(a.id, b.id);
}
export function canonicalTime(value: unknown): string {
  const t = asString(value);
  const date = new Date(t);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== t) throw new DecodingError("timestamp", "expected ISO milliseconds");
  return t;
}
// The spec does not set numeric caps. Large ordinary speeches and tab lists remain valid;
// unusually large metadata stays in the original recovery source rather than being truncated.
export const maxTitleLength = 65536;
export const maxSourceIDLength = 4096;
export const maxDocumentMembers = 10000;
export function decodeDocument(value: JSONValue): DocumentPayload {
  const o = asObject(value);
  if (o.schemaVersion !== 1 || Object.keys(o).length !== 1) throw new DecodingError("document", "unsupported identity");
  return { schemaVersion: 1 };
}
export function encodeDocument(p: DocumentPayload | DocumentOpPayload): JSONObject {
  return JSON.parse(canonicalJSON(p)) as JSONObject;
}
export function decodeDocumentOp(value: JSONValue): DocumentOpPayload {
  const o = asObject(value);
  const fail = (): never => { throw new DecodingError("documentop", "invalid operation"); };
  if (o.schemaVersion !== 1) fail();
  const uuid = (v: unknown): UUID => parseUUID(asString(v)) ?? fail();
  const ids = (v: unknown, nonempty = false): UUID[] => {
    const a = asArray(v).map(uuid);
    if (a.length > maxDocumentMembers || new Set(a).size !== a.length || (nonempty && !a.length)) fail();
    return a;
  };
  const title = (): string => {
    const t = asString(o.title);
    return t.length <= maxTitleLength ? t : fail();
  };
  const doc = () => ({ documentID: uuid(o.documentID) });
  const tab = () => ({ scriptID: uuid(o.scriptID) });
  const order = (): PlacementRef[] => {
    const refs = asArray(o.order).map(v => {
      const r = asObject(v);
      if (Object.keys(r).length !== 2) fail();
      return { scriptID: uuid(r.scriptID), placementID: uuid(r.placementID) };
    });
    if (refs.length > maxDocumentMembers || new Set(refs.map(r => r.scriptID)).size !== refs.length) fail();
    return refs;
  };
  const optionalOrder = () => o.order === undefined ? {} : { order: order() };
  let action: Actions;
  switch (o.action) {
    case "create": action = { action: "create", ...doc(), title: title(), createdAt: canonicalTime(o.createdAt),
      scriptIDs: ids(o.scriptIDs, o.duplicateOf === undefined), ...(o.duplicateOf === undefined ? {} : { duplicateOf: uuid(o.duplicateOf) }) }; break;
    case "addTab": action = { action: "addTab", ...doc(), ...tab(), ...optionalOrder() }; break;
    case "moveTab": action = { action: "moveTab", ...doc(), ...tab(), fromDocumentID: uuid(o.fromDocumentID), ...optionalOrder() }; break;
    case "renameDocument": action = { action: "renameDocument", ...doc(), title: title() }; break;
    case "renameTab": action = { action: "renameTab", ...tab(), title: title() }; break;
    case "reorderTabs": action = { action: "reorderTabs", ...doc(), order: order() }; break;
    case "reorderDocuments": action = { action: "reorderDocuments", documentIDs: ids(o.documentIDs) }; break;
    case "setArchived": action = { action: "setArchived", ...doc(), archived: typeof o.archived === "boolean" ? o.archived : fail() }; break;
    case "deleteDocument": action = { action: "deleteDocument", ...doc() }; break;
    case "restoreDocument": action = { action: "restoreDocument", ...doc(), deleteIDs: ids(o.deleteIDs, true) }; break;
    case "deleteTab": action = { action: "deleteTab", ...tab() }; break;
    case "restoreTab": action = { action: "restoreTab", ...tab(), deleteIDs: ids(o.deleteIDs, true) }; break;
    case "importGroup": action = { action: "importGroup", ...doc(), title: title(), scriptIDs: ids(o.scriptIDs, true), sourceEntryID: asString(o.sourceEntryID) }; break;
    case "importHomeOrder": action = { action: "importHomeOrder", documentIDs: ids(o.documentIDs) }; break;
    default: return fail();
  }
  const payload: DocumentOpPayload = { schemaVersion: 1, ...action };
  if (payload.action === "importGroup" && payload.sourceEntryID.length > maxSourceIDLength) fail();
  if (Object.keys(o).length !== Object.keys(payload).length) fail();
  return payload;
}
