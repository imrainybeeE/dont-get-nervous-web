// Each `withContext` is one IndexedDB transaction over the stores it touches. Decoding and encoding envelopes happens
// before or after the transaction, never inside a readonly one; a readwrite transaction awaits only its own requests.
import { asObject, asString, comparePreciseDates, decodeJSONBytes, DecodingError, optionalField, requiredField, type JSONObject, type JSONValue } from "../Support/JSONCoding.ts";
import { ChatMessage, ScriptEditProposal } from "../CoachAgent/index.ts";
import { FadeSettings, HintSettings } from "../Memorise/index.ts";
import { TakeDetail, TakeMode, TakeReport } from "../RehearsalAnalysis/index.ts";
import { ScriptDocument } from "../ScriptModel/index.ts";
import { newUUID, parseUUID, type UUID } from "../Support/UUID.ts";
import { retentionID, retentionKey, retentionIsValid, safeRecordingCutoff, validRetention } from "./RecordingRetention.ts";
import { requestResult, type CoachDatabase, type Context, type RecordStore, type StoreName, type StoreRecords, type TakeRecord } from "./Schema.ts";
import { AudioStore, type StoredRecording } from "./AudioStore.ts";
import { RemoteStoreError } from "./Types.ts";
import { canonicalTakeDetail, RecordKind, touch, type Payloads, type TakePayload } from "./SyncedModel.ts";
import { JSONCoding, StorageError, StoredMastery, SyncTime } from "./Values.ts";
import { JudgeSession, mergeJudgeSessions } from "./JudgeRepository.ts";
import { scriptOf } from "./ScriptRepository.ts";
import { readableTake } from "./TakeRepository.ts";
import { canonicalJSON, canonicalTime, deterministicID, epoch, immutableKind, isImport } from "./DocumentRecords.ts";
import { project, projectionStores, recoveryEntry } from "./DocumentProjection.ts";

/** A record file's content: `{kind, id, updatedAt, deletedAt, payload}`. Times use the same ISO 8601 text as the file's properties. */
export interface Envelope<P> {
  kind: RecordKind;
  id: UUID;
  updatedAt: string;
  deletedAt?: string | undefined;
  payload: P;
}

export class SyncFormatError extends Error {
  constructor() {
    super("SyncFormatError");
    this.name = "SyncFormatError";
  }
}

/** The offending file may itself have the wrong logical ID. */
export class RetentionFormatError extends SyncFormatError {}

/** A local record waiting for upload, already encoded. */
export interface OutgoingRecord {
  kind: RecordKind;
  id: UUID;
  updatedAt: Date;
  deleted: boolean;
  remoteFileID?: string | undefined;
  envelope: Uint8Array;
}

export interface LocalVersion {
  updatedAt: Date;
  remoteFileID?: string | undefined;
}

export type ApplyOutcome =
  /** The local copy is as new or newer. */
  | "kept"
  | "applied"
  /** Applied over a local edit that hadn't been uploaded yet. */
  | "replacedLocalEdit";

export interface ApplyResult {
  outcome: ApplyOutcome;
  /** The record is new to this device. */
  inserted: boolean;
  /** A recording removed when the applied record no longer names it. */
  droppedAudioFileName?: string | undefined;
  corrupt?: boolean;
}

export interface AudioReference {
  takeID: UUID;
  scriptID: UUID;
  updatedAt: Date;
  fileName?: string | undefined;
  remoteFileID?: string | undefined;
}

export interface ParentPurge {
  scriptID: UUID;
  parentVersion: string;
  fileName: string;
}

const accountKey = "remoteAccount";
const generationKey = "remoteAccountGeneration";
const subjectKey = "remoteAccountSubject";
const pendingAccountKey = "pendingRemoteAccount";
const localOnlyAccountKey = "localOnlyRemoteAccount";
const purgePrefix = "purgeCandidate:";
const pendingPurgePrefix = "pendingParentPurge:";
// Device-local fingerprint of the last body received from Drive (or the first
// successful creation). Uploading a subsequent local draft does not erase it.
const scriptBodyPrefix = "scriptRemoteBodyV1:";
const legacyMasteryPrefix = "legacyMasteryRevisionV1:";
const masteryRepairKey = "legacyMasteryRepairV2";
const recordStores: RecordStore[] = [...RecordKind.allCases];

export type AccountBinding =
  | { kind: "ready"; binding: string }
  | { kind: "accountMismatch"; previousAccount: string | undefined; nextAccount: string; confirmation: string; localOnly: boolean };

function accountMatches(previous: string, previousSubject: string | undefined, accountID: string, subject: string | undefined): boolean {
  // A verified subject is immutable even when an email changes. An old email-only
  // binding cannot establish that identity, so upgrading it requires confirmation.
  return previousSubject === undefined && subject === undefined ? previous === accountID
    : previousSubject !== undefined && previousSubject === subject;
}

function accountIdentity(accountID: string, subject: string | undefined): string {
  return JSON.stringify([accountID, subject]);
}

/** The sync engine's database access. Records stay inside this class; only values and encoded envelopes leave it. */
export class SyncDatabase {
  readonly database: CoachDatabase;
  private readonly binding: string | undefined;

  constructor(database: CoachDatabase, binding?: string) {
    this.database = database;
    this.binding = binding;
  }

  /** Establish first ownership, or suspend sync without changing any records.
   * The mismatch is committed before returning so old runs cannot keep writing. */
  prepareAccount(accountID: string, subject?: string, resumeOwner = true, hasRecovery = false): Promise<AccountBinding> {
    return this.database.withContext([...recordStores, "recordings", "documentDraft", "documentMigration", "syncState"], "readwrite", async (context) => {
      const previous = (await context.get("syncState", accountKey))?.value;
      const previousSubject = (await context.get("syncState", subjectKey))?.value;
      const generation = (await context.get("syncState", generationKey))?.value;
      const pending = (await context.get("syncState", pendingAccountKey))?.value;
      // Production Google grants carry a verified subject. A populated library
      // without an owner may be a previous student's offline/legacy work; the
      // first verified login is not evidence of ownership. Count inside the
      // same transaction as the binding so concurrent local writes cannot race.
      const unowned = previous === undefined && (pending !== undefined || (subject !== undefined &&
        (hasRecovery || (await Promise.all([...recordStores, "recordings", "documentDraft"].map(store =>
          requestResult<number>(context.transaction.objectStore(store).count())))).some(count => count > 0) ||
          (await context.all("documentMigration")).some(row => row.raw !== "" || row.entries.length > 0))));
      const matchesOwner = previous !== undefined && accountMatches(previous, previousSubject, accountID, subject);
      if (pending !== undefined && matchesOwner && !resumeOwner) throw new RemoteStoreError({ kind: "notSignedIn" });
      // Work may have been created while a different student was using the
      // suspended local library. Returning to the old owner must not silently
      // export that work either. Require a fresh choice to resume that account.
      if (unowned || pending !== undefined || (previous !== undefined && !matchesOwner)) {
        const identity = accountIdentity(accountID, subject);
        const confirmation = pending === identity && generation !== undefined ? generation : newUUID();
        const localOnly = pending === identity && (await context.get("syncState", localOnlyAccountKey))?.value === confirmation;
        await context.put("syncState", { key: pendingAccountKey, value: identity });
        await context.put("syncState", { key: generationKey, value: confirmation });
        if (!localOnly) await context.delete("syncState", localOnlyAccountKey);
        return { kind: "accountMismatch", previousAccount: previous, nextAccount: accountID, confirmation, localOnly };
      }
      if (previous === accountID && generation !== undefined && pending === undefined) {
        return { kind: "ready", binding: generation };
      }
      const binding = newUUID();
      await context.put("syncState", { key: accountKey, value: accountID });
      if (subject !== undefined) await context.put("syncState", { key: subjectKey, value: subject });
      await context.delete("syncState", pendingAccountKey);
      await context.delete("syncState", localOnlyAccountKey);
      await context.put("syncState", { key: generationKey, value: binding });
      return { kind: "ready", binding };
    });
  }

  async bindAccount(accountID: string, subject?: string): Promise<string> {
    const result = await this.prepareAccount(accountID, subject, false);
    if (result.kind !== "ready") throw new RemoteStoreError({ kind: "notSignedIn" });
    return result.binding;
  }

  keepLocal(accountID: string, subject: string | undefined, confirmation: string): Promise<void> {
    return this.database.withContext(["syncState"], "readwrite", async context => {
      if ((await context.get("syncState", pendingAccountKey))?.value !== accountIdentity(accountID, subject) ||
          (await context.get("syncState", generationKey))?.value !== confirmation) {
        throw new RemoteStoreError({ kind: "notSignedIn" });
      }
      await context.put("syncState", { key: localOnlyAccountKey, value: confirmation });
    });
  }

  /** The confirmation belongs to one pending switch, not any later sign-in. */
  moveAccount(accountID: string, subject: string | undefined, confirmation: string): Promise<void> {
    return this.database.withContext([...recordStores, "syncState"], "readwrite", async context => {
      if ((await context.get("syncState", pendingAccountKey))?.value !== accountIdentity(accountID, subject) ||
          (await context.get("syncState", generationKey))?.value !== confirmation) {
        throw new RemoteStoreError({ kind: "notSignedIn" });
      }
      const previous = (await context.get("syncState", accountKey))?.value;
      const previousSubject = (await context.get("syncState", subjectKey))?.value;
      // Resuming the same owner after explicit confirmation needs no transfer
      // of remote identifiers. An actual ownership change resets them.
      if (previous === undefined || !accountMatches(previous, previousSubject, accountID, subject)) await resetState(context);
      await context.put("syncState", { key: accountKey, value: accountID });
      if (subject !== undefined) await context.put("syncState", { key: subjectKey, value: subject });
      else await context.delete("syncState", subjectKey);
      await context.delete("syncState", pendingAccountKey);
      await context.delete("syncState", localOnlyAccountKey);
      await context.put("syncState", { key: generationKey, value: newUUID() });
    });
  }

  currentBinding(accountID: string, subject?: string): Promise<string> {
    return this.database.withContext(["syncState"], "readwrite", async (context) => {
      const previous = (await context.get("syncState", accountKey))?.value;
      const previousSubject = (await context.get("syncState", subjectKey))?.value;
      if (previous === undefined || !accountMatches(previous, previousSubject, accountID, subject) ||
          await context.get("syncState", pendingAccountKey)) {
        throw new RemoteStoreError({ kind: "notSignedIn" });
      }
      const generation = (await context.get("syncState", generationKey))?.value;
      if (generation !== undefined) return generation;
      // Existing installations may have bound an account before generations were introduced.
      const binding = newUUID();
      await context.put("syncState", { key: generationKey, value: binding });
      return binding;
    });
  }

  everBound(): Promise<boolean> {
    return this.database.withContext(["syncState"], "readonly", async (context) =>
      await context.get("syncState", accountKey) !== undefined || await context.get("syncState", pendingAccountKey) !== undefined);
  }

  async checkBinding(): Promise<void> {
    await this.withContext(["syncState"], "readonly", async () => {});
  }

  private withContext<T>(stores: StoreName[], mode: IDBTransactionMode, body: (context: Context) => Promise<T>): Promise<T> {
    const binding = this.binding;
    return this.database.withContext([...new Set([...stores, "syncState" as const])], mode, async (context) => {
      await checkBinding(context, binding);
      return body(context);
    });
  }

  value(key: string): Promise<string | undefined> {
    return this.withContext(["syncState"], "readonly", async (context) => (await context.get("syncState", key))?.value);
  }

  setValue(value: string, key: string): Promise<void> {
    return this.withContext(["syncState"], "readwrite", async (context) => {
      const record = await context.get("syncState", key);
      if (record) {
        record.value = value;
        await context.put("syncState", record);
      } else {
        await context.put("syncState", { key, value });
      }
    });
  }

  localVersion(kind: RecordKind, id: UUID): Promise<LocalVersion | undefined> {
    return this.withContext([kind], "readonly", async (context) => {
      const record = await context.get(kind, id);
      return record && { updatedAt: record.updatedAt, remoteFileID: record.remoteFileID };
    });
  }

  /** Applies a downloaded record file if it is newer than the local copy (or there is none). Tombstones apply like any edit. */
  apply(data: Uint8Array, fileID: string, canonicalFileID = fileID): Promise<ApplyResult> {
    return applyEnvelope(this.database, decodeEnvelope(data), fileID, canonicalFileID, this.binding);
  }

  applyImmutableGroup(data: Uint8Array[], canonicalFileID: string): Promise<ApplyResult> {
    return applyImmutableEnvelopes(this.database, data.map(decodeEnvelope), canonicalFileID, this.binding);
  }

  /** Forgets remote file IDs, without dropping the ownership barrier. */
  resetRemoteState(): Promise<void> {
    return this.withContext([...recordStores, "syncState"], "readwrite", async (context) => {
      await resetState(context);
      await context.put("syncState", { key: generationKey, value: newUUID() });
    });
  }

  /** Puts scripts that just arrived from other devices after this device's own, oldest first. The list order is
   *  each device's own, so it never syncs. */
  async placeArrivedScripts(ids: ReadonlySet<UUID>): Promise<void> {
    if (ids.size === 0) return;
    await this.withContext(["script"], "readwrite", async (context) => {
      const all = await context.all("script");
      let next = Math.max(-1, ...all.filter((script) => !ids.has(script.id)).map((script) => script.sortOrder)) + 1;
      const arrived = all.filter((script) => ids.has(script.id)).sort((a, b) =>
        comparePreciseDates(a.createdAt, a.createdAtReferenceSeconds, b.createdAt, b.createdAtReferenceSeconds)
        || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      for (const script of arrived) {
        script.sortOrder = next;
        next += 1;
        await context.put("script", script);
      }
    });
  }

  async outgoing(): Promise<OutgoingRecord[]> {
    // An upgraded device may already have downloaded every affected take and
    // aggregate. Reconcile once even when Drive has no further changes.
    if (this.binding !== undefined) await this.withContext(["mastery", "script", "take"], "readwrite", async context => {
      if (await context.get("syncState", masteryRepairKey)) return;
      for (const record of await context.all("mastery")) await reconcileLegacyMastery(context, record.id);
      await context.put("syncState", {key: masteryRepairKey, value: "1"});
    });
    const waiting = await this.withContext(recordStores, "readonly", async (context) => {
      const lists: Pending[] = [];
      for (const kind of RecordKind.allCases) lists.push(...await waitingForUpload(kind, context));
      return lists;
    });
    return waiting.map(({ kind, record }) => ({
      kind, id: record.id, updatedAt: record.updatedAt, deleted: record.deletedAt !== undefined,
      remoteFileID: record.remoteFileID, envelope: encodeRecord(kind, record),
    }));
  }

  /** Whether a downloaded record file holds exactly the local record. */
  async matchesLocal(data: Uint8Array): Promise<boolean> {
    const remote = decodeEnvelope(data);
    const local = await this.withContext([remote.kind], "readonly", (context) => context.get(remote.kind, remote.id));
    return local !== undefined && !("detailData" in local && !readableTake(local)) && envelopesEqual(remote, local);
  }

  /** Moves a pending record's `updatedAt` to `newTime` and returns its new envelope, unless it was edited after `expected`. */
  async restamp(kind: RecordKind, id: UUID, expected: Date, newTime: Date): Promise<Uint8Array | undefined> {
    if (immutableKind(kind)) throw new SyncFormatError();
    const record = await this.withContext([kind], "readwrite", async (context) => {
      const record = await context.get(kind, id);
      if (!record || ("detailData" in record && !readableTake(record))
          || SyncTime.millis(record.updatedAt) !== SyncTime.millis(expected)) return undefined;
      record.updatedAt = newTime;
      record.needsUpload = true;
      await context.put(kind, record);
      return record;
    });
    return record && encodeRecord(kind, record);
  }

  /** Clears `needsUpload` unless the record was edited again while it uploaded. */
  markUploaded(kind: RecordKind, id: UUID, updatedAt: Date, fileID: string): Promise<void> {
    return this.withContext([kind], "readwrite", async (context) => {
      const record = await context.get(kind, id);
      if (!record) return;
      if ("body" in record && record.remoteFileID === undefined
          && SyncTime.millis(record.updatedAt) === SyncTime.millis(updatedAt)
          && !await context.get("syncState", scriptBodyPrefix + id)) {
        await rememberScriptBody(context, id, record.body);
      }
      record.remoteFileID = fileID;
      if (SyncTime.millis(record.updatedAt) === SyncTime.millis(updatedAt)) record.needsUpload = false;
      await context.put(kind, record);
    });
  }

  /** A Drive file disappeared (the user cleared the app's Drive data, say): upload what it held again. */
  forgetRemoteFile(fileID: string): Promise<void> {
    return this.withContext(recordStores, "readwrite", async (context) => {
      for (const kind of RecordKind.allCases) await forgetRemoteFile(kind, fileID, context);
      for (const take of await context.allWhere("take", "audioRemoteFileID", fileID)) {
        // Keep a durable retry anchor until a staged parent purge has been
        // reconciled, including a crash after Drive accepted DELETE.
        if (await context.get("syncState", pendingPurgePrefix + take.id)) continue;
        take.audioRemoteFileID = undefined;
        await context.put("take", take);
      }
    });
  }

  // Audio

  /** A script tombstone must survive two successful pulls before its takes can be purged.
   * Explicit take deletion retains the existing retention behaviour. Candidates are device-local sync state. */
  clearExpiredRecordings(now: Date, blocked: ReadonlySet<string> = new Set()): Promise<string[]> {
    return this.withContext(["setting", "script", "take", "recordings"], "readwrite", async (context) => {
      if (blocked.has(RecordKind.fileName("setting", retentionID))) return [];
      const cutoff = await safeRecordingCutoff(context, now);
      const candidates = new Map((await context.all("syncState")).filter(s => s.key.startsWith(purgePrefix)).map(s => [s.key, s.value]));
      const scripts = new Map((await context.all("script")).map(script => [script.id, script]));
      const names: string[] = [];
      for (const take of await context.all("take")) {
        if (!readableTake(take)) continue;
        const key = purgePrefix + take.id;
        const name = take.audioFileName;
        if (!cutoff || !name || blocked.has(RecordKind.fileName("take", take.id)) || blocked.has(RecordKind.fileName("script", take.scriptID))) continue;
        const parent = scripts.get(take.scriptID);
        const explicitlyDeleted = take.deletedAt !== undefined && take.deletedAt <= cutoff;
        const parentDeleted = parent?.deletedAt !== undefined && parent.deletedAt <= cutoff;
        if (!explicitlyDeleted && !parentDeleted) continue;
        if (!explicitlyDeleted && parent) {
          const stamp = JSON.stringify([parent.id, SyncTime.text(parent.updatedAt), SyncTime.text(take.updatedAt), name]);
          if (candidates.get(key) !== stamp || parent.needsUpload) {
            await context.put("syncState", { key, value: stamp });
            candidates.delete(key);
            continue;
          }
          // Keep the bytes until the parent tombstone is rechecked at upload and the
          // resulting take is reconciled on a subsequent pull.
          if (!take.audioRemoteFileID) continue;
          const pending: ParentPurge = {scriptID: parent.id, parentVersion: SyncTime.text(parent.updatedAt), fileName: name};
          await context.put("syncState", {key: pendingPurgePrefix + take.id, value: JSON.stringify(pending)});
        }
        names.push(name);
        take.audioFileName = undefined;
        take.detailData = canonicalTakeDetail(take.detailData, undefined);
        touch(take);
        await context.put("take", take);
        if (explicitlyDeleted) await requestResult(context.transaction.objectStore("recordings").delete(AudioStore.safeName(name)));
      }
      for (const key of candidates.keys()) await context.delete("syncState", key);
      return names;
    });
  }

  async parentPurge(takeID: UUID): Promise<ParentPurge | undefined> {
    const value = await this.value(pendingPurgePrefix + takeID);
    return value === undefined ? undefined : JSON.parse(value) as ParentPurge;
  }

  /** A restoration invalidates a parent-only purge, even if its metadata was already uploaded. */
  cancelParentPurge(takeID: UUID, purge: ParentPurge): Promise<void> {
    return this.withContext(["take"], "readwrite", async context => {
      const take = await context.get("take", takeID);
      if (take && !readableTake(take)) return;
      if (take && take.scriptID === purge.scriptID && take.deletedAt === undefined
          && take.audioFileName === undefined && AudioStore.isValidRecordingName(purge.fileName, takeID)) {
        take.audioFileName = purge.fileName;
        take.detailData = canonicalTakeDetail(take.detailData, purge.fileName);
        // The old Drive ID may already have been deleted; the audio upload
        // path will find a surviving sibling or upload the durable backup.
        take.audioRemoteFileID = undefined;
        touch(take);
        await context.put("take", take);
      }
      await context.delete("syncState", pendingPurgePrefix + takeID);
    });
  }

  /** Persist recovery bytes and the purge intent together before deleting any Drive audio. */
  stageParentPurgeBackup(reference: AudioReference, purge: ParentPurge, data?: Uint8Array): Promise<boolean> {
    return this.withContext(["take", "recordings"], "readwrite", async context => {
      const take = await context.get("take", reference.takeID);
      if (!take || !sameReference(take, reference) || take.deletedAt !== undefined
          || !AudioStore.isValidRecordingName(purge.fileName, take.id)) return false;
      const existing = await AudioStore.get(context.transaction.objectStore("recordings"), purge.fileName);
      if (!existing) {
        if (!data) return false;
        await AudioStore.put(context, purge.fileName, {type: AudioStore.mimeType(purge.fileName), bytes: data.slice().buffer});
      }
      await context.put("syncState", {key: pendingPurgePrefix + take.id, value: JSON.stringify(purge)});
      return true;
    });
  }

  parentPurgeStillValid(purge: ParentPurge, now: Date): Promise<boolean> {
    return this.withContext(["script", "setting"], "readonly", async context => {
      const parent = await context.get("script", purge.scriptID);
      const cutoff = await safeRecordingCutoff(context, now);
      return !!(parent?.deletedAt && cutoff && parent.deletedAt <= cutoff
        && !parent.needsUpload && SyncTime.text(parent.updatedAt) === purge.parentVersion);
    });
  }

  retentionIsValid(): Promise<boolean> {
    return this.withContext(["setting"], "readonly", retentionIsValid);
  }

  /** Takes whose recording is on this device but not on Drive yet. A take's record uploads before its audio. */
  pendingAudio(): Promise<AudioReference[]> {
    return this.withContext(["take"], "readonly", async (context) =>
      (await context.all("take"))
        .filter((take) => readableTake(take) && take.audioFileName !== undefined && take.audioRemoteFileID === undefined && take.remoteFileID !== undefined)
        .filter((take) => take.deletedAt === undefined)
        .map(audioReference));
  }

  /** Takes whose recording was removed but is still on Drive. The take's record, saying it has no recording, uploads first. */
  droppedRemoteAudio(): Promise<AudioReference[]> {
    return this.withContext(["take"], "readonly", async (context) =>
      (await context.all("take"))
        .filter((take) => readableTake(take) && take.audioFileName === undefined && take.audioRemoteFileID !== undefined && !take.needsUpload)
        .map(audioReference));
  }

  /** Forgets the take's Drive recording once it was deleted, unless the take names a recording again. */
  clearDroppedAudioRemoteFile(takeID: UUID, fileID: string): Promise<void> {
    return this.withContext(["take", "recordings", "script", "setting"], "readwrite", async (context) => {
      const take = await context.get("take", takeID);
      if (!take || !readableTake(take) || take.audioFileName !== undefined || take.audioRemoteFileID !== fileID) return;
      const pending = await context.get("syncState", pendingPurgePrefix + takeID);
      if (pending) {
        const purge = JSON.parse(pending.value) as ParentPurge;
        // The final remote check cannot serialize a same-device restore or
        // setting update. Recheck both within the transaction removing bytes.
        const parent = await context.get("script", purge.scriptID);
        const cutoff = await safeRecordingCutoff(context, new Date());
        const valid = parent?.deletedAt && cutoff && parent.deletedAt <= cutoff
          && !parent.needsUpload && SyncTime.text(parent.updatedAt) === purge.parentVersion;
        if (!valid) {
          if (take.scriptID === purge.scriptID && take.deletedAt === undefined
              && AudioStore.isValidRecordingName(purge.fileName, take.id)
              && await AudioStore.get(context.transaction.objectStore("recordings"), purge.fileName)) {
            take.audioFileName = purge.fileName;
            take.detailData = canonicalTakeDetail(take.detailData, purge.fileName);
            take.audioRemoteFileID = undefined;
            touch(take);
            await context.put("take", take);
            await context.delete("syncState", pendingPurgePrefix + takeID);
          }
          return;
        }
        await requestResult(context.transaction.objectStore("recordings").delete(AudioStore.safeName(purge.fileName)));
        await context.delete("syncState", pendingPurgePrefix + takeID);
      }
      take.audioRemoteFileID = undefined;
      await context.put("take", take);
    });
  }

  audioReference(takeID: UUID): Promise<AudioReference | undefined> {
    return this.withContext(["take"], "readonly", async (context) => {
      const take = await context.get("take", takeID);
      return take && audioReference(take);
    });
  }

  /** A pull can also remember an orphan of a purged take, so push can verify the purge and delete it. */
  setAudioRemoteFile(takeID: UUID, fileID: string, fileName: string, expected?: AudioReference, allowDropped = false): Promise<boolean> {
    return this.withContext(["take"], "readwrite", async (context) => {
      const take = await context.get("take", takeID);
      if (!take || !readableTake(take) || (take.audioFileName !== fileName && !(allowDropped && take.audioFileName === undefined)) || !AudioStore.isValidRecordingName(fileName, takeID)
          || (expected && !sameReference(take, expected))) return false;
      take.audioRemoteFileID = take.audioRemoteFileID !== undefined && take.audioRemoteFileID < fileID ? take.audioRemoteFileID : fileID;
      await context.put("take", take);
      return true;
    });
  }

  localAudio(reference: AudioReference): Promise<Blob | undefined> {
    return this.withContext(["take", "recordings"], "readonly", async (context) => {
      const take = await context.get("take", reference.takeID);
      if (!take || !sameReference(take, reference) || !reference.fileName) throw StorageError.noAudio();
      return AudioStore.blob(await AudioStore.get(context.transaction.objectStore("recordings"), reference.fileName));
    });
  }

  /** Revalidate the exact take version and account in the transaction installing its audio. */
  installAudio(reference: AudioReference, fileID: string, data: Uint8Array): Promise<Blob> {
    const name = reference.fileName;
    if (!name || !AudioStore.isValidRecordingName(name, reference.takeID)) throw StorageError.noAudio();
    const recording: StoredRecording = { type: AudioStore.mimeType(name), bytes: data.slice().buffer };
    return this.withContext(["take", "recordings"], "readwrite", async (context) => {
      const take = await context.get("take", reference.takeID);
      if (!take || !sameReference(take, reference)) throw StorageError.noAudio();
      const existing = await AudioStore.get(context.transaction.objectStore("recordings"), name);
      if (!existing) await AudioStore.put(context, name, recording);
      take.audioRemoteFileID = fileID;
      await context.put("take", take);
      return AudioStore.blob(existing ?? recording) as Blob;
    });
  }
}

// Per-model work

interface Pending {
  kind: RecordKind;
  record: StoreRecords[RecordKind];
}

/** A decoded envelope with its payload typed by its kind. */
type AnyEnvelope = Envelope<Payloads[RecordKind]> & { kind: RecordKind };

/** `EnvelopeHeader` then `Envelope<M.Payload>`: the kind picks the payload type. */
export function decodeEnvelope(data: Uint8Array): AnyEnvelope {
  const json = decodeJSONBytes(data);
  const object = asObject(json);
  const raw = requiredField(object, "kind", asString);
  const kind = RecordKind.make(raw);
  if (kind === undefined) throw new DecodingError("kind", `unknown case "${raw}"`);
  const rawPayload = object.payload;
  const claimsRetention = kind === "setting" &&
    ((typeof object.id === "string" && parseUUID(object.id) === retentionID) ||
     (rawPayload !== null && typeof rawPayload === "object" && !Array.isArray(rawPayload) && rawPayload.key === retentionKey));
  let envelope: AnyEnvelope;
  try { envelope = decodeTyped(kind, object); }
  catch (error) { if (claimsRetention) throw new RetentionFormatError(); throw error; }
  if (immutableKind(kind)) {
    canonicalTime(envelope.updatedAt);
    if (Object.hasOwn(object, "deletedAt") || Object.keys(object).length !== 4) throw new SyncFormatError();
    if (kind === "document" && envelope.updatedAt !== epoch) throw new SyncFormatError();
    if (kind === "documentop") {
      const p = envelope.payload as Payloads["documentop"];
      if (isImport(p) && (envelope.updatedAt !== epoch || envelope.id !== deterministicID("dgn.document." + p.action + ".v1", p))) throw new SyncFormatError();
      if (!isImport(p) && new Date(envelope.updatedAt).getTime() <= 0) throw new SyncFormatError();
      if ((p.action === "addTab" || p.action === "moveTab") && p.order &&
          !p.order.some(ref => ref.scriptID === p.scriptID && ref.placementID === envelope.id)) throw new SyncFormatError();
    }
  }
  if (kind === "take" && !AudioStore.isValidRecordingName((envelope.payload as TakePayload).audioFileName, envelope.id)) {
    throw new SyncFormatError();
  }
  // The envelope's Data fields must also decode to the types their repositories read.
  const payload = envelope.payload;
  if ("modeData" in payload) {
    const mode = JSONCoding.decode(TakeMode.decode, payload.modeData);
    const detail = JSONCoding.decode(TakeDetail.decode, payload.detailData);
    const report = JSONCoding.decode(TakeReport.decode, payload.reportData);
    if (detail.id !== envelope.id || detail.scriptID !== payload.scriptID || detail.revision !== payload.revisionRaw
        || !canonicalEqual(TakeMode.encode(detail.mode), TakeMode.encode(mode))
        || comparePreciseDates(detail.startedAt, detail.startedAtReferenceSeconds, payload.startedAt, payload.startedAtReferenceSeconds) !== 0
        || !Number.isFinite(payload.startedAt.getTime())
        || detail.duration !== payload.duration || report.duration !== payload.duration || !Number.isFinite(payload.duration) || payload.duration < 0
        || report.fromMemory !== payload.fromMemory || report.accuracy !== payload.accuracy
        || ![report.fromMemory, report.accuracy, report.reached].every(value => value >= 0 && value <= 1)
        || !AudioStore.isValidRecordingName(detail.audioFileName, envelope.id)
        || (payload.audioFileName !== undefined && payload.audioFileName !== detail.audioFileName)) throw new SyncFormatError();
    if (detail.tokenTexts) {
      const count = detail.tokenTexts.length;
      if (![detail.statuses.length, detail.visibility.length, detail.outcomes.length, detail.tokenTimes.length].every(length => length === count)
          || (mode.kind === "drill" && (mode.tokens.lowerBound < 0 || mode.tokens.upperBound > count
              || mode.tokens.lowerBound >= mode.tokens.upperBound || mode.cleanPassesNeeded <= 0))) throw new SyncFormatError();
    }
  } else if (kind === "settings") {
    const settings = payload as Payloads["settings"];
    if (settings.fadeSettingsData) JSONCoding.decode(FadeSettings.decode, settings.fadeSettingsData);
    if (settings.hintSettingsData) JSONCoding.decode(HintSettings.decode, settings.hintSettingsData);
  } else if ("messageData" in payload) {
    const message = JSONCoding.decode(ChatMessage.decode, payload.messageData);
    if (message.id !== envelope.id || !Number.isFinite(payload.createdAt.getTime())
        || comparePreciseDates(message.createdAt, message.createdAtReferenceSeconds, payload.createdAt, payload.createdAtReferenceSeconds) !== 0) throw new SyncFormatError();
  } else if ("proposalData" in payload) {
    const proposal = JSONCoding.decode(ScriptEditProposal.decode, payload.proposalData);
    if (proposal.id !== envelope.id || proposal.scriptID !== payload.scriptID || proposal.status !== payload.statusRaw) throw new SyncFormatError();
  } else if ("masteryData" in payload) {
    const stored = JSONCoding.decode(StoredMastery.decode, payload.masteryData);
    if (stored.tokenTexts.length !== stored.snapshot.tokens.length || stored.snapshot.rounds < 0 ||
        stored.snapshot.tokens.some(token => Math.min(token.cleanStreak, token.cleanTotal, token.missTotal, token.hintTotal) < 0)) throw new SyncFormatError();
  } else if ("valueData" in payload) {
    if (payload.key === retentionKey || envelope.id === retentionID) {
      if (payload.key !== retentionKey || envelope.id !== retentionID) throw new RetentionFormatError();
      try { if (!validRetention(decodeJSONBytes(payload.valueData))) throw new RetentionFormatError(); }
      catch { throw new RetentionFormatError(); }
    }
    decodeJSONBytes(payload.valueData);
  } else if ("sessionData" in payload) {
    const session = JSONCoding.decode(JudgeSession.decode, payload.sessionData);
    if (session.id !== envelope.id || session.scriptID !== payload.scriptID || !Number.isFinite(payload.startedAt.getTime())
        || comparePreciseDates(session.startedAt, session.startedAtReferenceSeconds, payload.startedAt, payload.startedAtReferenceSeconds) !== 0) throw new SyncFormatError();
  }
  return envelope;
}

function decodeTyped<K extends RecordKind>(kind: K, object: JSONObject): Envelope<Payloads[K]> & { kind: K } {
  const model = RecordKind.model(kind);
  const id = parseUUID(requiredField(object, "id", asString));
  if (id === undefined) throw new DecodingError("id", "expected a UUID");
  return {
    kind,
    id,
    updatedAt: requiredField(object, "updatedAt", asString),
    deletedAt: optionalField(object, "deletedAt", asString),
    payload: requiredField(object, "payload", (value: JSONValue, path: string) => model.decodePayload(value, path)),
  };
}

async function applyImmutableEnvelopes(database: CoachDatabase, envelopes: AnyEnvelope[], canonicalFileID: string, binding?: string): Promise<ApplyResult> {
  const envelope = envelopes[0];
  if (!envelope || !immutableKind(envelope.kind) || envelopes.some(e => e.kind !== envelope.kind || e.id !== envelope.id)) throw new SyncFormatError();
  const kind = envelope.kind;
  return database.withContext([...projectionStores, "syncState"], "readwrite", async context => {
      await checkBinding(context, binding);
      if (kind === "document") {
        const previous = await context.get("document", envelope.id);
        if (!previous || previous.needsUpload || previous.remoteFileID !== canonicalFileID)
          await context.put("document", { id: envelope.id, payload: {schemaVersion: 1}, updatedAt: new Date(0), needsUpload: false, remoteFileID: canonicalFileID });
        return { outcome: previous ? "kept" : "applied", inserted: !previous };
      }
      const p = envelope.payload as Payloads["documentop"];
      const previous = await context.get("documentop", envelope.id);
      const updatedAt = new Date(envelope.updatedAt);
      const clock = (await context.get("documentState", "clock"))?.value ?? 0;
      const high = Math.max(clock, ...envelopes.filter(e => !isImport(e.payload as Payloads["documentop"])).map(e => new Date(e.updatedAt).getTime()));
      if (high > clock) await context.put("documentState", {key: "clock", value: high});
      const variants = [...new Set([
        ...(previous?.conflicting ?? []),
        ...(previous ? [canonicalJSON(encodeEnvelope({...envelopeOf("documentop", previous), kind:"documentop"}))] : []),
        ...envelopes.map(e => canonicalJSON(encodeEnvelope(e))),
      ])].sort();
      if (variants.length > 1) {
        if (previous && !previous.conflicting?.length) {
          const verified = await project(context);
          const key = "corruption:" + envelope.id;
          await context.put("documentMigration", {key, raw: "", entries: [recoveryEntry("lastVerifiedProjection", {
            opID: envelope.id, documents: verified.documents.map(d => d.view),
          })]});
        }
        if (!previous?.conflicting || previous.conflicting.length !== variants.length)
          await context.put("documentop", {
            ...(previous ?? {id:envelope.id,payload:p,updatedAt}), conflicting:variants, needsUpload:false, remoteFileID:canonicalFileID,
          });
        return {outcome:"applied",inserted:!previous,corrupt:true};
      }
      if (previous) {
        if (!previous.conflicting?.length && (previous.needsUpload || previous.remoteFileID !== canonicalFileID))
          await context.put("documentop", {...previous, needsUpload: false, remoteFileID: canonicalFileID});
        return {outcome:"kept",inserted:false};
      }
      await context.put("documentop", {id:envelope.id,payload:p,updatedAt,needsUpload:false,remoteFileID:canonicalFileID});
      return {outcome:"applied",inserted:true};
  });
}

async function applyEnvelope<K extends RecordKind>(database: CoachDatabase, envelope: Envelope<Payloads[K]> & { kind: K }, fileID: string, canonicalFileID: string, binding?: string): Promise<ApplyResult> {
  const kind = envelope.kind;
  if (immutableKind(kind)) return applyImmutableEnvelopes(database, [envelope], canonicalFileID, binding);
  const model = RecordKind.model(kind);
  const updatedAt = SyncTime.parse(envelope.updatedAt);
  if (updatedAt === undefined) throw new SyncFormatError();
  let deletedAt: Date | undefined;
  if (envelope.deletedAt !== undefined) {
    deletedAt = SyncTime.parse(envelope.deletedAt);
    if (deletedAt === undefined) throw new SyncFormatError();
  }

  return database.withContext([kind, "syncState", "recordings", ...(kind === "take" ? ["setting" as const, "script" as const, "mastery" as const] : []),
    ...(kind === "mastery" ? ["script" as const, "take" as const] : []),
    ...(kind === "script" ? ["documentMigration" as const] : [])], "readwrite", async (context) => {
    await checkBinding(context, binding);
    let record: StoreRecords[K];
    const result: ApplyResult = { outcome: "applied", inserted: false };
    const local = await context.get(kind, envelope.id);
    if ("masteryData" in envelope.payload && deletedAt === undefined) {
      const incoming = JSONCoding.decode(StoredMastery.decode, envelope.payload.masteryData);
      if (!incoming.evidence) await context.put("syncState", {
        key: legacyMasteryPrefix + envelope.id + ":" + incoming.snapshot.revision, value: "1",
      });
    }
    if (local) {
      const remoteTime = SyncTime.millis(updatedAt), localTime = SyncTime.millis(local.updatedAt);
      // Equal setting versions converge on the canonical physical file, including
      // when removing a duplicate has made its former local copy dirty.
      const canonicalTie = remoteTime === localTime && fileID === canonicalFileID
        && (kind === "setting" ? !envelopesEqual(envelope, local)
          : !local.needsUpload && local.remoteFileID !== canonicalFileID);
      if ("body" in local && "body" in envelope.payload) {
        const before = scriptBodyFingerprint(local.body), incoming = scriptBodyFingerprint(envelope.payload.body);
        const seen = (await context.get("syncState", scriptBodyPrefix + envelope.id))?.value;
        if (before !== incoming) {
          if (remoteTime > localTime || canonicalTie) {
            // A successful upload does not make an independently authored draft
            // disposable. Upgraded installations without a fingerprint err on
            // the side of retaining the body they have.
            if (before !== seen) await retainScriptRevision(context, scriptOf(local), local.updatedAt);
            await rememberScriptBody(context, envelope.id, envelope.payload.body);
          } else if (incoming !== seen) {
            // A losing remote draft is still available in this download,
            // even if the newer local body was already uploaded.
            const remote = RecordKind.model("script").make(envelope.id, envelope.payload);
            await retainScriptRevision(context, scriptOf(remote), updatedAt);
          }
        }
      }
      if ("masteryData" in local && "masteryData" in envelope.payload
          && local.deletedAt === undefined && deletedAt === undefined) {
        const script = await context.get("script", envelope.id);
        if (script) {
          const here = JSONCoding.decode(StoredMastery.decode, local.masteryData);
          const there = JSONCoding.decode(StoredMastery.decode, envelope.payload.masteryData);
          const document = new ScriptDocument(scriptOf(script));
          const remoteWins = remoteTime > localTime || canonicalTie;
          const winner = remoteWins ? there : here;
          const other = remoteWins ? here : there;
          const merged = StoredMastery.mergeEvidence(here, there, document)
            ?? StoredMastery.reconcileLegacy(winner, other, document, envelope.id,
              await masteryDetails(context, envelope.id, document.revision) ?? []);
          if (merged) {
            const data = JSONCoding.encode(StoredMastery.encode(merged));
            const winnerData = remoteWins ? envelope.payload.masteryData : local.masteryData;
            if (!canonicalEqual(decodeJSONBytes(data), decodeJSONBytes(winnerData))) {
              local.masteryData = data;
              local.updatedAt = SyncTime.stamp(new Date(Math.max(remoteTime, localTime)));
              local.needsUpload = true;
              local.remoteFileID = canonicalFileID;
              await context.put(kind, local);
              await reconcileLegacyMastery(context, envelope.id);
              return {outcome: "applied", inserted: false};
            }
          }
        }
      }
      if ("sessionData" in local && "sessionData" in envelope.payload
          && local.deletedAt === undefined && deletedAt === undefined) {
        const here = JSONCoding.decode(JudgeSession.decode, local.sessionData);
        const there = JSONCoding.decode(JudgeSession.decode, envelope.payload.sessionData);
        const remoteWins = remoteTime > localTime || canonicalTie;
        const merged = remoteWins ? mergeJudgeSessions(there, here) : mergeJudgeSessions(here, there);
        const data = JSONCoding.encode(JudgeSession.encode(merged));
        const incoming = remoteWins ? envelope.payload.sessionData : local.sessionData;
        if (!canonicalEqual(decodeJSONBytes(data), decodeJSONBytes(incoming))) {
          local.sessionData = data;
          local.updatedAt = SyncTime.stamp(new Date(Math.max(remoteTime, localTime)));
          local.needsUpload = true;
          local.remoteFileID = canonicalFileID;
          await context.put(kind, local);
          return { outcome: "applied", inserted: false };
        }
      }
      if (!(remoteTime > localTime || canonicalTie)) {
        if (local.remoteFileID !== canonicalFileID) {
          if (localTime > remoteTime) local.needsUpload = true;
          local.remoteFileID = canonicalFileID;
          await context.put(kind, local);
        }
        // A racing legacy writer can replace the canonical physical file with
        // an older aggregate after our upload was acknowledged. Keeping the
        // local copy is insufficient: fresh readers need the repair too.
        if ("masteryData" in local && "masteryData" in envelope.payload
            && local.deletedAt === undefined && deletedAt === undefined
            && fileID === canonicalFileID && !local.needsUpload
            && !canonicalEqual(decodeJSONBytes(local.masteryData), decodeJSONBytes(envelope.payload.masteryData))) {
          local.needsUpload = true;
          await context.put(kind, local);
        }
        const repaired = kind === "mastery" && await reconcileLegacyMastery(context, envelope.id);
        return { outcome: repaired ? "applied" : "kept", inserted: false };
      }
      if (local.needsUpload) {
        result.outcome = "replacedLocalEdit";
      }
      const audioBefore = model.localAudioFileName(local);
      if (kind === "take" && audioBefore !== undefined && "audioFileName" in local
          && (envelope.payload as TakePayload).audioFileName !== audioBefore && !await retentionIsValid(context)) {
        throw new RetentionFormatError();
      }
      model.apply(local, envelope.payload);
      if (audioBefore !== undefined && model.localAudioFileName(local) !== audioBefore) {
        result.droppedAudioFileName = audioBefore;
        await requestResult(context.transaction.objectStore("recordings").delete(AudioStore.safeName(audioBefore)));
      }
      record = local;
    } else {
      record = model.make(envelope.id, envelope.payload);
      result.inserted = true;
      if ("body" in record) await rememberScriptBody(context, envelope.id, record.body);
    }
    record.updatedAt = updatedAt;
    record.deletedAt = deletedAt;
    // A newer version on a duplicate must be copied to the canonical file before it is considered uploaded.
    record.needsUpload = fileID !== canonicalFileID;
    record.remoteFileID = canonicalFileID;
    await context.put(kind, record);
    if (kind === "mastery") await reconcileLegacyMastery(context, envelope.id);
    if ("detailData" in record) await reconcileLegacyMastery(context, record.scriptID);
    return result;
  });
}

async function reconcileLegacyMastery(context: Context, scriptID: UUID): Promise<boolean> {
  const record = await context.get("mastery", scriptID);
  const script = await context.get("script", scriptID);
  if (!record || record.deletedAt || !script) return false;
  let stored: StoredMastery;
  try { stored = JSONCoding.decode(StoredMastery.decode, record.masteryData); }
  catch (error) {
    // A corrupt local aggregate must not prevent a valid take from arriving.
    if (error instanceof DecodingError) return false;
    throw error;
  }
  const marker = await context.get("syncState", legacyMasteryPrefix + scriptID + ":" + stored.snapshot.revision);
  // An exact history from zero has no anonymous rounds. A nonzero base may
  // have come from a legacy snapshot before this repair was installed.
  if (stored.evidence && stored.evidence.base.rounds === 0 && !marker) return false;
  const details = await masteryDetails(context, scriptID, stored.snapshot.revision);
  if (!details) return false;
  const repaired = StoredMastery.reconcileLegacy(stored, undefined, new ScriptDocument(scriptOf(script)), scriptID, details);
  if (!repaired) return false;
  const data = JSONCoding.encode(StoredMastery.encode(repaired));
  if (canonicalEqual(decodeJSONBytes(data), decodeJSONBytes(record.masteryData))) return false;
  record.masteryData = data;
  touch(record);
  await context.put("mastery", record);
  return true;
}

async function masteryDetails(context: Context, scriptID: UUID, revision: string): Promise<TakeDetail[] | undefined> {
  const details: TakeDetail[] = [];
  for (const take of await context.allWhere("take", "scriptID", scriptID)) {
    if (take.revisionRaw !== revision) continue;
    if (!readableTake(take)) return undefined;
    const detail = JSONCoding.decode(TakeDetail.decode, take.detailData);
    if (detail.id !== take.id || detail.scriptID !== scriptID || detail.revision !== revision) return undefined;
    details.push(detail);
  }
  return details;
}

function scriptBodyFingerprint(body: string): UUID {
  return deterministicID("dgn.scriptRemoteBody.v1", body.normalize("NFC"));
}

async function rememberScriptBody(context: Context, id: UUID, body: string): Promise<void> {
  await context.put("syncState", {key: scriptBodyPrefix + id, value: scriptBodyFingerprint(body)});
}

async function retainScriptRevision(context: Context, script: ReturnType<typeof scriptOf>, at: Date): Promise<void> {
  const entry = recoveryEntry("conflictingScriptRevision", {script, updatedAt: SyncTime.text(at)});
  // The same body can be restamped or downloaded repeatedly. Preserve its first
  // recovery entry, including the original timestamp, without duplicating it.
  const key = "scriptConflictBody:" + deterministicID("dgn.scriptConflictBody.v1", {
    id: script.id, body: script.body.normalize("NFC"),
  });
  if (await context.get("documentMigration", key)) return;
  // The earlier recovery implementation keyed entries by the whole revision
  // including its timestamp. Do not duplicate an old entry after a restamp.
  for (const row of await context.all("documentMigration")) {
    if (!row.key.startsWith("scriptConflict:")) continue;
    if (row.entries.some(value => {
      if (!value || typeof value !== "object" || !("evidence" in value)) return false;
      const evidence = value.evidence;
      if (!evidence || typeof evidence !== "object" || !("script" in evidence)) return false;
      const old = evidence.script;
      return !!old && typeof old === "object" && "id" in old && old.id === script.id
        && "body" in old && typeof old.body === "string" && old.body.normalize("NFC") === script.body.normalize("NFC");
    })) return;
  }
  await context.put("documentMigration", {key, raw: "", entries: [entry]});
}

async function waitingForUpload<K extends RecordKind>(kind: K, context: Context): Promise<Pending[]> {
  return (await context.all(kind)).filter((record) => record.needsUpload && !("conflicting" in record && record.conflicting?.length)
    && !("detailData" in record && !readableTake(record))).map((record) => ({ kind, record }));
}

async function resetRemote<K extends RecordKind>(kind: K, context: Context): Promise<void> {
  for (const record of await context.all(kind)) {
    record.remoteFileID = undefined;
    record.needsUpload = true;
    await context.put(kind, record);
  }
}

async function forgetRemoteFile<K extends RecordKind>(kind: K, fileID: string, context: Context): Promise<void> {
  for (const record of await context.allWhere(kind, "remoteFileID", fileID)) {
    record.remoteFileID = undefined;
    record.needsUpload = true;
    await context.put(kind, record);
  }
}

function envelopeOf<K extends RecordKind>(kind: K, record: StoreRecords[K]): Envelope<Payloads[K]> {
  return {
    kind, id: record.id, updatedAt: immutableKind(kind) ? record.updatedAt.toISOString() : SyncTime.text(record.updatedAt),
    deletedAt: record.deletedAt && SyncTime.text(record.deletedAt), payload: RecordKind.model(kind).payload(record),
  };
}

function encodeEnvelope<K extends RecordKind>(envelope: Envelope<Payloads[K]> & { kind: K }): JSONObject {
  const object: JSONObject = {
    kind: envelope.kind, id: envelope.id, updatedAt: envelope.updatedAt,
    payload: RecordKind.model(envelope.kind).encodePayload(envelope.payload),
  };
  if (envelope.deletedAt !== undefined) object.deletedAt = envelope.deletedAt;
  return object;
}

/** The encoded envelope of a record. */
export function encodeRecord<K extends RecordKind>(kind: K, record: StoreRecords[K]): Uint8Array {
  const envelope = encodeEnvelope({ ...envelopeOf(kind, record), kind });
  return immutableKind(kind) ? new TextEncoder().encode(canonicalJSON(envelope)) : JSONCoding.encode(envelope);
}

/** String equality is canonical; encoded data is ASCII base64 and remains byte-exact. */
function envelopesEqual<K extends RecordKind>(remote: Envelope<Payloads[K]> & { kind: K }, local: StoreRecords[K]): boolean {
  if (immutableKind(remote.kind)) return canonicalJSON(encodeEnvelope(remote)) === canonicalJSON(encodeEnvelope({...envelopeOf(remote.kind, local), kind:remote.kind}));
  return canonicalEqual(encodeEnvelope(remote), encodeEnvelope({ ...envelopeOf(remote.kind, local), kind: remote.kind }));
}

function audioReference(take: TakeRecord): AudioReference {
  return { takeID: take.id, scriptID: take.scriptID, updatedAt: take.updatedAt, fileName: take.audioFileName, remoteFileID: take.audioRemoteFileID };
}


function canonicalEqual(a: JSONValue, b: JSONValue): boolean {
  if (typeof a === "string" && typeof b === "string") return a.normalize("NFC") === b.normalize("NFC");
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((value, index) => canonicalEqual(value, b[index]!));
  if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && canonicalEqual(a[key]!, b[key]!));
  }
  return false;
}

function sameReference(take: TakeRecord, reference: AudioReference): boolean {
  return readableTake(take) && take.audioFileName === reference.fileName && take.audioRemoteFileID === reference.remoteFileID
    && SyncTime.millis(take.updatedAt) === SyncTime.millis(reference.updatedAt);
}

async function checkBinding(context: Context, binding: string | undefined): Promise<void> {
  if (binding !== undefined && (await context.get("syncState", generationKey))?.value !== binding) {
    throw new RemoteStoreError({ kind: "notSignedIn" });
  }
}

async function resetState(context: Context): Promise<void> {
  for (const kind of RecordKind.allCases) await resetRemote(kind, context);
  for (const take of await context.all("take")) {
    take.audioRemoteFileID = undefined;
    await context.put("take", take);
  }
  for (const state of await context.all("syncState")) {
    if (![accountKey, subjectKey, generationKey, pendingAccountKey, localOnlyAccountKey].includes(state.key) &&
        !state.key.startsWith(legacyMasteryPrefix)) await context.delete("syncState", state.key);
  }
}

/** Whether this library was ever bound to a Drive account. It stays bound after signing out. */
export function syncEverBound(container: CoachDatabase): Promise<boolean> {
  return new SyncDatabase(container).everBound();
}
