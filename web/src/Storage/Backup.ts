// Portable, versioned backups. Reuse the sync envelope codec and merge
// implementation; no credentials, account binding or Drive file IDs travel.
// Active rehearsal checkpoints and audio journals are outside this format.
import { sha256 } from "@noble/hashes/sha2.js";
import { ChatMessage } from "../CoachAgent/index.ts";
import { asArray, asObject, asString, decodeData, decodeJSONBytes, encodeData, encodeJSONBytes, type JSONObject, type JSONValue } from "../Support/JSONCoding.ts";
import { parseUUID, type UUID } from "../Support/UUID.ts";
import { ScriptLanguage, Strictness } from "../ScriptModel/index.ts";
import { AppSettings } from "./AppSettings.ts";
import { AudioStore, type StoredRecording } from "./AudioStore.ts";
import { canonicalJSON, deterministicID } from "./DocumentRecords.ts";
import { project, recoveryEntry } from "./DocumentProjection.ts";
import { CoachDatabase, Context, SettingRecord, requestResult, type StoreName, type StoreRecords, type RecordStore } from "./Schema.ts";
import { scriptOf } from "./ScriptRepository.ts";
import { decodeEnvelope, encodeRecord, SyncDatabase } from "./SyncDatabase.ts";
import { RecordKind, type TakePayload } from "./SyncedModel.ts";
import { SyncTime } from "./Values.ts";

const format = "dontgetnervous-backup";
const version = 1;
// Script before mastery (merge checks the current script); setting before take
// (retention checks). All mutable and immutable record kinds, including tombstones.
const kinds: readonly RecordKind[] = ["script", "settings", "setting", "take", "mastery", "thread", "message", "proposal", "judge", "document", "documentop"];
const stores: StoreName[] = [...kinds, "documentMigration", "documentState", "documentDraft", "recordings"];
const settingKeys = AppSettings.fields(AppSettings.make());

export class BackupError extends Error {
  constructor(message: string) { super(message); this.name = "BackupError"; }
}
export interface BackupImportResult {
  inserted: number;
  updated: number;
  kept: number;
  recordingsRestored: number;
  draftsRestored: number;
}
interface Row {
  bytes: Uint8Array;
  envelope: ReturnType<typeof decodeEnvelope>;
  variants: string[];
  fullVariants: Uint8Array[];
}
interface Recording {
  takeID: UUID;
  name: string;
  updatedAt: string;
  stored: StoredRecording;
}
interface Parsed {
  rows: Row[];
  recordings: Recording[];
  order: UUID[];
  recovery: StoreRecords["documentMigration"][];
  drafts: StoreRecords["documentDraft"][];
}

function permittedSetting(key: string, id: UUID): boolean {
  return settingKeys.has(key) && SettingRecord.id(key) === id;
}
function invalid(): never { throw new BackupError("This backup contains invalid or damaged data. No work was imported."); }
function uuid(value: unknown): UUID {
  return parseUUID(asString(value)) ?? invalid();
}
function date(value: string): Date {
  return SyncTime.parse(value) ?? invalid();
}
function exactKeys(object: JSONObject, keys: string[]): void {
  if (Object.keys(object).some(key => !keys.includes(key))) invalid();
}

// Fail closed rather than silently modifying a student's speech or a signed
// provider message. Never include the offending value in the error.
function credentialError(): never {
  throw new BackupError("This backup contains credential material. Remove it from the saved content before exporting or importing again.");
}
const credentialField = /^(?:api.?key|access.?token|refresh.?token|id.?token|client.?secret|authorization|password|secret[s]?|credentials?|x-api-key|x-goog-api-key)$/i;
const credentialText = /(?:\bsk-(?:or-v1-|ant-api\d+-)?[A-Za-z0-9_-]{20,}|\bAIza[A-Za-z0-9_-]{35}|\bya29\.[A-Za-z0-9_-]{12,}|\bBearer\s+[A-Za-z0-9._~-]{16,})/i;
const embeddedJSONFields = new Set(["modeData", "detailData", "reportData", "fadeSettingsData", "hintSettingsData", "masteryData", "messageData", "proposalData", "valueData", "sessionData"]);
async function deviceCredentials(context: Context): Promise<string[]> {
  const store = context.transaction.objectStore("secrets");
  const keys = await requestResult<IDBValidKey[]>(store.getAllKeys());
  const values: string[] = [];
  for (const key of keys) {
    if (Array.isArray(key) && key[0] === "dontgetnervous.device-settings") continue;
    const data = await requestResult<unknown>(store.get(key));
    if (!(data instanceof Uint8Array)) continue;
    const value = new TextDecoder().decode(data);
    if (!value) continue;
    let parsed: unknown;
    try { parsed = JSON.parse(value); } catch { /* Plain provider key. */ }
    if (parsed && typeof parsed === "object" && "accessToken" in parsed && typeof parsed.accessToken === "string") {
      values.push(parsed.accessToken);
      for (const name of ["refreshToken", "idToken"] as const) {
        if (name in parsed && typeof (parsed as Record<string, unknown>)[name] === "string") values.push((parsed as Record<string, string>)[name]!);
      }
    } else values.push(value);
  }
  return [...new Set(values.filter(Boolean))];
}

function checkCredentials(value: JSONValue, keys: readonly string[], depth = 0): void {
  if (depth > 100) invalid();
  if (typeof value === "string") {
    if (credentialText.test(value) || keys.some(key => value.includes(key) || value.includes(encodeURIComponent(key)))) credentialError();
    // Tool arguments, provider metadata and migration sources can be JSON
    // strings, including escaped keys. Inspect their decoded content as well.
    const trimmed = value.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[") || trimmed.startsWith('"')) {
      let nested: JSONValue | undefined;
      try { nested = JSON.parse(trimmed) as JSONValue; } catch { /* Ordinary text. */ }
      if (nested !== undefined && nested !== value) checkCredentials(nested, keys, depth + 1);
    } else {
      // Provider errors and judge responses can embed a JSON object in prose
      // or a fenced block rather than returning a bare JSON string.
      const start = trimmed.indexOf("{"), end = trimmed.lastIndexOf("}");
      if (start >= 0 && end > start) {
        let nested: JSONValue | undefined;
        try { nested = JSON.parse(trimmed.slice(start, end + 1)) as JSONValue; } catch { /* Ordinary text. */ }
        if (nested !== undefined) checkCredentials(nested, keys, depth + 1);
      }
    }
    if (/"(?:api.?key|access.?token|refresh.?token|id.?token|client.?secret|authorization|password|secrets?)"\s*:/i.test(value)) credentialError();
  } else if (Array.isArray(value)) {
    for (const item of value) checkCredentials(item, keys, depth + 1);
  } else if (value && typeof value === "object") {
    for (const [name, item] of Object.entries(value)) {
      if (credentialField.test(name) || (name.toLowerCase() === "token" && typeof item === "string")) credentialError();
      checkCredentials(name, keys, depth + 1);
      if (embeddedJSONFields.has(name) && typeof item === "string") {
        let decoded: JSONValue | undefined;
        try { decoded = decodeJSONBytes(decodeData(item)); } catch { /* The envelope validator handles malformed data. */ }
        if (decoded !== undefined) {
          checkCredentials(decoded, keys, depth + 1);
          if (name === "messageData") {
            let joined: string | undefined;
            try { joined = ChatMessage.modelText(ChatMessage.decode(decoded)); } catch { /* Validated by sync. */ }
            if (joined !== undefined) checkCredentials(joined, keys, depth + 1);
          }
        }
      }
      checkCredentials(item, keys, depth + 1);
    }
  }
}
function checkBackupCredentials(root: JSONObject, keys: readonly string[]): void {
  // Binary recordings are separately checked for ownership and integrity.
  // They are not JSON credentials or provider response data.
  for (const [key, value] of Object.entries(root)) if (key !== "recordings") checkCredentials(value, keys);
}
function checksum(bytes: Uint8Array): string {
  return Array.from(sha256(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}

function parse(data: Uint8Array, keys: readonly string[] = []): Parsed {
  try {
    const root = asObject(decodeJSONBytes(data));
    if (root.format !== format) throw new BackupError("This is not a don't get nervous! backup file.");
    if (root.version !== version) throw new BackupError("This backup version is not supported. Export a new backup using a compatible app version.");
    exactKeys(root, ["format", "version", "records", "recordings", "scriptOrder", "recovery", "drafts"]);
    checkBackupCredentials(root, keys);
    const seen = new Set<string>();
    const rows = asArray(root.records).map(item => {
      const row = asObject(item);
      exactKeys(row, ["envelope", "variants"]);
      const bytes = encodeJSONBytes(asObject(row.envelope));
      const envelope = decodeEnvelope(bytes);
      date(envelope.updatedAt);
      if (envelope.deletedAt !== undefined) date(envelope.deletedAt);
      if ("key" in envelope.payload && !permittedSetting(envelope.payload.key, envelope.id)) invalid();
      const key = RecordKind.fileName(envelope.kind, envelope.id);
      if (seen.has(key)) invalid();
      seen.add(key);
      const variants = asArray(row.variants).map(value => asString(value));
      if (variants.length && (envelope.kind !== "documentop" || new Set(variants).size < 2)) invalid();
      // These strings are quarantine evidence, not executable operations. They
      // can be malformed or payload-only, so preserve their exact contents.
      const fullVariants = variants.flatMap(variant => {
        const bytes = new TextEncoder().encode(variant);
        try {
          const other = decodeEnvelope(bytes);
          if (other.kind === "documentop" && other.id === envelope.id) return [bytes];
        } catch { /* Preserve undecodable variants as quarantine evidence only. */ }
        return [];
      });
      return { bytes, envelope, variants, fullVariants };
    });
    rows.sort((a,b) => kinds.indexOf(a.envelope.kind) - kinds.indexOf(b.envelope.kind));
    const takes = new Map(rows.filter(row => row.envelope.kind === "take").map(row => [row.envelope.id, row.envelope]));
    const audioNames = new Set<string>();
    const recordings = asArray(root.recordings).map(item => {
      const row = asObject(item);
      exactKeys(row, ["takeID", "name", "updatedAt", "bytes", "sha256"]);
      const takeID = uuid(row.takeID), name = asString(row.name), updatedAt = asString(row.updatedAt);
      const take = takes.get(takeID);
      if (!take || take.updatedAt !== updatedAt || (take.payload as TakePayload).audioFileName !== name ||
          !AudioStore.isValidRecordingName(name, takeID) || audioNames.has(name)) invalid();
      audioNames.add(name);
      const bytes = decodeData(row.bytes);
      if (!bytes.byteLength || (row.sha256 !== undefined && row.sha256 !== checksum(bytes))) invalid();
      return {takeID, name, updatedAt, stored: {type: AudioStore.mimeType(name), bytes: bytes.slice().buffer}};
    });
    const order = asArray(root.scriptOrder).map(uuid);
    const scripts = new Set(rows.filter(row => row.envelope.kind === "script").map(row => row.envelope.id));
    if (order.length !== scripts.size || new Set(order).size !== order.length || order.some(id => !scripts.has(id))) invalid();
    const recoveryKeys = new Set<string>();
    const recovery = asArray(root.recovery).map(item => {
      const row = asObject(item);
      exactKeys(row, ["key", "raw", "entries", "aliases"]);
      const key = asString(row.key), raw = asString(row.raw);
      if (!key || recoveryKeys.has(key)) invalid();
      recoveryKeys.add(key);
      const entriesByID = new Map<UUID, ReturnType<typeof recoveryEntry>>();
      for (const value of asArray(row.entries)) {
        const entry = asObject(value);
        exactKeys(entry, ["id", "reason", "evidence"]);
        const id = uuid(entry.id), reason = asString(entry.reason);
        if (!Object.hasOwn(entry, "evidence")) invalid();
        const candidate = {id, reason, evidence: entry.evidence};
        if (recoveryEntry(reason, entry.evidence).id !== id) invalid();
        const previous = entriesByID.get(id);
        if (previous && canonicalJSON(previous) !== canonicalJSON(candidate)) invalid();
        entriesByID.set(id, candidate);
      }
      const entries = [...entriesByID.values()];
      const aliases: Record<string, UUID | null> = Object.create(null);
      if (row.aliases !== undefined) for (const [alias, value] of Object.entries(asObject(row.aliases))) {
        aliases[alias] = value === null ? null : uuid(value);
      }
      return {key, raw, entries, ...(row.aliases === undefined ? {} : {aliases})};
    });
    const draftIDs = new Set<UUID>();
    const drafts = asArray(root.drafts).map(item => {
      const row = asObject(item);
      exactKeys(row, ["id", "version", "fields"]);
      const id = uuid(row.id), version = uuid(row.version);
      if (draftIDs.has(id)) invalid();
      draftIDs.add(id);
      const input = asObject(row.fields);
      exactKeys(input, ["title", "body", "language", "locale", "strictness"]);
      const fields: StoreRecords["documentDraft"]["fields"] = {};
      for (const key of ["title", "body", "locale"] as const) {
        if (input[key] !== undefined) fields[key] = asString(input[key]);
      }
      if (input.language !== undefined) fields.language = ScriptLanguage.allCases.find(value => value === input.language) ?? invalid();
      if (input.strictness !== undefined) fields.strictness = Strictness.allCases.find(value => value === input.strictness) ?? invalid();
      if (!Object.keys(fields).length) invalid();
      return {id, version, fields};
    });
    return {rows, recordings, order, recovery, drafts};
  } catch (error) {
    if (error instanceof BackupError) throw error;
    return invalid();
  }
}

/** A backup is a local import, not a successful Drive pull. Keep the sync
 * merge code in the outer transaction, but suppress its remote-only metadata
 * writes. A derived legacy mastery marker is local learning provenance, not
 * remote bookkeeping. Context.put tracks projection changes on the real transaction. */
class RestoreContext extends Context {
  private readonly outer: Context;
  constructor(outer: Context) { super(outer.transaction); this.outer = outer; }
  override put<S extends RecordStore>(store: S, record: StoreRecords[S]): Promise<void> {
    if (store === "syncState" && !("key" in record && record.key.startsWith("legacyMasteryRevisionV1:"))) return Promise.resolve();
    // The backup path has already retained the losing body regardless of its
    // Drive fingerprint, including older recovery keys. Avoid duplicate evidence.
    if (store === "documentMigration" && "key" in record &&
        (record.key.startsWith("scriptConflictBody:") || record.key.startsWith("scriptConflict:"))) return Promise.resolve();
    return this.outer.put(store, record);
  }
  override delete(store: RecordStore, key: string): Promise<void> {
    return store === "syncState" ? Promise.resolve() : this.outer.delete(store, key);
  }
}
class RestoreDatabase extends CoachDatabase {
  private readonly context: RestoreContext;
  constructor(database: CoachDatabase, context: Context) {
    super(database.db);
    this.context = new RestoreContext(context);
  }
  override async withContext<T>(names: StoreName[], mode: IDBTransactionMode, body: (context: Context) => Promise<T>): Promise<T> {
    if (mode !== "readwrite" || names.some(name => !this.context.transaction.objectStoreNames.contains(name))) {
      throw new Error("Unexpected backup merge transaction");
    }
    return body(this.context);
  }
}

async function preserveLosingScript(context: Context, row: Row): Promise<void> {
  const envelope = row.envelope;
  if (envelope.kind !== "script" || !("body" in envelope.payload)) return;
  const local = await context.get("script", envelope.id);
  if (!local || local.body.normalize("NFC") === envelope.payload.body.normalize("NFC")) return;
  const incoming = RecordKind.model("script").make(envelope.id, envelope.payload);
  const remoteTime = date(envelope.updatedAt);
  const loses = remoteTime > local.updatedAt ? local : incoming;
  const at = loses === local ? local.updatedAt : remoteTime;
  const script = scriptOf(loses);
  const entry = recoveryEntry("conflictingScriptRevision", {script, updatedAt: SyncTime.text(at)});
  const key = "scriptConflictBody:" + deterministicID("dgn.scriptConflictBody.v1", {id: script.id, body: script.body.normalize("NFC")});
  await mergeRecovery(context, {key, raw: "", entries: [entry]});
}

function revisionFingerprint(row: StoreRecords["documentMigration"]): string | undefined {
  if (row.raw !== "" || row.aliases || row.entries.length !== 1) return undefined;
  try {
    const entry = asObject(row.entries[0]);
    if (entry.reason !== "conflictingScriptRevision") return undefined;
    const script = asObject(asObject(entry.evidence).script);
    return deterministicID("dgn.scriptConflictBody.v1", {id: uuid(script.id), body: asString(script.body).normalize("NFC")});
  } catch { return undefined; }
}

async function mergeRecovery(context: Context, incoming: StoreRecords["documentMigration"]): Promise<void> {
  const fingerprint = revisionFingerprint(incoming);
  if (fingerprint && (await context.all("documentMigration")).some(row => revisionFingerprint(row) === fingerprint)) return;
  const local = await context.get("documentMigration", incoming.key);
  if (!local) { await context.put("documentMigration", incoming); return; }
  if (canonicalJSON(local) === canonicalJSON(incoming)) return;
  // Never replace evidence or aliases on a conflicting device-local key.
  const {key: _sourceKey, ...content} = incoming;
  const key = "backupRecovery:" + deterministicID("dgn.backup.recovery.v1", content);
  if (!await context.get("documentMigration", key)) await context.put("documentMigration", {...incoming, key});
}

/** A consistent snapshot of saved local data. Missing remote-only recordings
 * are never fetched implicitly; the caller can download them first if desired.
 * Active rehearsal checkpoints and audio journals are deliberately excluded. */
export class Backup {
  private readonly database: CoachDatabase;
  constructor(database: CoachDatabase) { this.database = database; }

  async export({includeRecordings = false}: {includeRecordings?: boolean} = {}): Promise<Blob> {
    try {
      const {snapshot, keys} = await this.database.withContext([...stores, "secrets"], "readonly", async context => {
        const keys = await deviceCredentials(context);
        const records: JSONValue[] = [], recordings: JSONValue[] = [];
        for (const kind of kinds) for (const record of await context.all(kind)) {
          if ("key" in record && !permittedSetting(record.key, record.id)) continue;
          const envelope = decodeJSONBytes(encodeRecord(kind, record));
          records.push({envelope, variants: "conflicting" in record ? record.conflicting ?? [] : []});
          if (includeRecordings && "audioFileName" in record && record.audioFileName) {
            const name = record.audioFileName;
            const audio = await AudioStore.get(context.transaction.objectStore("recordings"), name);
            if (audio?.bytes.byteLength) {
              const bytes = new Uint8Array(audio.bytes);
              recordings.push({takeID: record.id, name, updatedAt: SyncTime.text(record.updatedAt), bytes: encodeData(bytes), sha256: checksum(bytes)});
            }
          }
        }
        const scriptOrder = (await context.all("script")).sort((a,b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id)).map(s => s.id);
        const recovery = await context.all("documentMigration");
        const drafts = await context.all("documentDraft");
        return {snapshot: {format, version, records, recordings, scriptOrder, recovery, drafts}, keys};
      });
      const bytes = new TextEncoder().encode(canonicalJSON(snapshot));
      // Do not hand the student a file that the importer cannot read.
      parse(bytes, keys);
      return new Blob([bytes], {type: "application/json"});
    } catch (error) {
      if (error instanceof BackupError && error.message.includes("credential material")) throw error;
      throw new BackupError("Could not create a complete backup. Your saved work was not changed.");
    }
  }

  async import(file: Blob): Promise<BackupImportResult> {
    let parsed: Parsed;
    let bytes: Uint8Array;
    try { bytes = new Uint8Array(await file.arrayBuffer()); parsed = parse(bytes); }
    catch (error) { if (error instanceof BackupError) throw error; return invalid(); }
    try {
      return await this.database.withContext([...stores, "syncState", "secrets"], "readwrite", async context => {
        checkBackupCredentials(asObject(decodeJSONBytes(bytes)), await deviceCredentials(context));
        const sync = new SyncDatabase(new RestoreDatabase(this.database, context));
        const result: BackupImportResult = {inserted: 0, updated: 0, kept: 0, recordingsRestored: 0, draftsRestored: 0};
        const existingScripts = await context.all("script");
        const newScripts = new Set<UUID>();
        for (const row of parsed.rows) {
          const {kind, id} = row.envelope;
          const before = await context.get(kind, id);
          await preserveLosingScript(context, row);
          // Different physical IDs disable Drive's equal-timestamp canonical-file
          // tie breaker. The real local Drive ID is retained below, if any.
          const canonical = before?.remoteFileID ?? "";
          const applied = row.fullVariants.length
            ? await sync.applyImmutableGroup([row.bytes, ...row.fullVariants], canonical)
            : await sync.apply(row.bytes, canonical + "\0", canonical);
          const after = await context.get(kind, id);
          if (!after) throw new Error("Missing restored record");
          after.remoteFileID = before?.remoteFileID;
          after.needsUpload = applied.outcome !== "kept" || !before ? true : before.needsUpload;
          let changed = applied.outcome !== "kept";
          if ("conflicting" in after || row.variants.length) {
            if (kind !== "documentop") throw new Error("Unexpected conflict evidence");
            const op = after as StoreRecords["documentop"];
            if (row.variants.length) {
              // Payload-only or malformed variants cannot be reapplied as sync
              // envelopes. Preserve the last verified projection before quarantine.
              if (before && !op.conflicting?.length) {
                const verified = await project(context);
                const entry = recoveryEntry("lastVerifiedProjection", {opID: id, documents: verified.documents.map(d => d.view)});
                await mergeRecovery(context, {key: "corruption:" + id, raw: "", entries: [entry]});
              }
              op.conflicting = [...new Set([...(op.conflicting ?? []), ...row.variants])].sort();
            }
            if (op.conflicting?.length) op.needsUpload = false;
            const oldVariants = before && "conflicting" in before ? before.conflicting : undefined;
            changed = canonicalJSON(oldVariants ?? []) !== canonicalJSON(op.conflicting ?? []);
          }
          await context.put(kind, after);
          if (applied.inserted) {
            result.inserted++;
            if (kind === "script") newScripts.add(id);
          } else if (!changed) result.kept++;
          else result.updated++;
        }
        let sortOrder = existingScripts.reduce((max, s) => Math.max(max, s.sortOrder), -1) + 1;
        for (const id of parsed.order) if (newScripts.has(id)) {
          const script = await context.get("script", id);
          if (script) { script.sortOrder = sortOrder++; await context.put("script", script); }
        }
        const incomingTakes = new Map(parsed.rows.filter(row => row.envelope.kind === "take").map(row => [row.envelope.id, row]));
        for (const audio of parsed.recordings) {
          const take = await context.get("take", audio.takeID);
          // Only install bytes for the exact winning version, without replacing
          // existing bytes or resurrecting a newer removal of audio.
          const incoming = incomingTakes.get(audio.takeID);
          if (!take || take.audioFileName !== audio.name || SyncTime.text(take.updatedAt) !== audio.updatedAt ||
              !incoming || canonicalJSON(decodeJSONBytes(encodeRecord("take", take))) !== canonicalJSON(decodeJSONBytes(incoming.bytes)) ||
              await AudioStore.get(context.transaction.objectStore("recordings"), audio.name)) continue;
          await AudioStore.put(context, audio.name, audio.stored);
          result.recordingsRestored++;
        }
        const incomingScripts = new Map(parsed.rows.filter(row => row.envelope.kind === "script").map(row => [row.envelope.id, row]));
        for (const draft of parsed.drafts) {
          const local = await context.get("documentDraft", draft.id);
          if (local && canonicalJSON(local) === canonicalJSON(draft)) continue;
          const script = await context.get("script", draft.id);
          const incoming = incomingScripts.get(draft.id);
          // Drafts lack a timestamp or base revision: install only when their
          // saved script also won the merge, and no local draft would be lost.
          if (!local && script && !script.deletedAt && incoming &&
              canonicalJSON(decodeJSONBytes(encodeRecord("script", script))) === canonicalJSON(decodeJSONBytes(incoming.bytes))) {
            await context.put("documentDraft", draft);
            result.draftsRestored++;
          } else {
            const entry = recoveryEntry("backupDraftConflict", {draft, savedScript: incoming && decodeJSONBytes(incoming.bytes)});
            await mergeRecovery(context, {key: "backupDraft:" + entry.id, raw: "", entries: [entry]});
          }
        }
        // Merge source recovery after the sync rules have retained the target's
        // evidence, so a conflicting key cannot overwrite the target snapshot.
        for (const evidence of parsed.recovery) await mergeRecovery(context, evidence);
        return result;
      });
    } catch (error) {
      if (error instanceof BackupError) throw error;
      throw new BackupError("Could not restore this backup. No work was imported; check available storage and try again.");
    }
  }
}
