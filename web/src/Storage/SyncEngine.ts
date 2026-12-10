import { parseUUID, type UUID } from "../Support/UUID.ts";
import { DecodingError } from "../Support/JSONCoding.ts";
import { AudioStore } from "./AudioStore.ts";
import { AppSettings } from "./AppSettings.ts";
import { retentionID } from "./RecordingRetention.ts";
import type { CoachDatabase } from "./Schema.ts";
import { SyncDatabase, SyncFormatError, RetentionFormatError, decodeEnvelope, type ApplyResult, type OutgoingRecord, type ParentPurge } from "./SyncDatabase.ts";
import { RecordKind, type TakePayload } from "./SyncedModel.ts";
import { RemoteStoreError, type RemoteFile, type RemoteStore } from "./Types.ts";
import { StorageError, SyncTime } from "./Values.ts";
import { immutableKind } from "./DocumentRecords.ts";

export interface SyncReport {
  /** Record files and recordings uploaded. */
  pushed: number;
  /** Records changed here from another device. */
  pulled: number;
  /** Local edits that lost to a newer edit from another device. */
  conflicts: number;
  /** Files that failed. Temporary and unreadable files retry next sync. */
  errors: number;
}

export const SyncReport = {
  make: ({ pushed = 0, pulled = 0, conflicts = 0, errors = 0 }: Partial<SyncReport> = {}): SyncReport => ({ pushed, pulled, conflicts, errors }),
};

type RunReport = SyncReport & { networkErrors: Set<string> };

/** Syncs the database with the user's other devices through a `RemoteStore`, one file per record.
 *  The newest `updatedAt` wins; deletes are tombstones, so they win the same way. Recordings upload once and
 *  download only when someone plays them. */
export class SyncEngine {
  #networkErrors: string[] = [];
  /** Distinct transport failures from the latest sync attempt; cleared on a successful retry. */
  get networkErrors(): readonly string[] { return [...this.#networkErrors]; }
  static readonly changesTokenKey = "remoteChangesToken";
  private static readonly canonicalRecordsKey = "canonicalRecordsV3";
  private static readonly unreadableKey = "unreadableRemoteFilesV1";
  private static readonly unresolvedAudioKey = "unresolvedRemoteAudioV1";
  private readonly uploaded = new Map<string, RemoteFile>();
  static readonly accountKey = "remoteAccount";

  private readonly database: SyncDatabase;
  private readonly remote: RemoteStore;
  private readonly audioStore: AudioStore;
  private readonly accountID: string;
  private readonly accountSubject: string | undefined;
  private readonly lock: SyncLock;
  private prepared = false;

  /** A Drive is bound to this library until the user explicitly moves or erases it. */
  constructor({ container, remote, audioStore, accountID, accountSubject, lock }: {
    container: CoachDatabase; remote: RemoteStore; audioStore: AudioStore; accountID: string; accountSubject?: string | undefined; lock?: SyncLock;
  }) {
    this.database = new SyncDatabase(container);
    this.remote = remote;
    this.audioStore = audioStore;
    this.accountID = accountID;
    this.accountSubject = accountSubject;
    this.lock = lock ?? defaultLock(container);
  }

  static prepareAccountBinding(container: CoachDatabase, accountID: string, accountSubject?: string, hasRecovery = false) {
    return new SyncDatabase(container).prepareAccount(accountID, accountSubject, true, hasRecovery);
  }

  /** Whether this library was ever bound to a Drive account. It stays bound after signing out. */
  static everBound(container: CoachDatabase): Promise<boolean> {
    return new SyncDatabase(container).everBound();
  }

  async prepareAccount(hasRecovery = false) {
    const result = await this.database.prepareAccount(this.accountID, this.accountSubject, true, hasRecovery);
    this.prepared = true;
    return result;
  }

  /** Only called after a user confirms the specific pending account switch. */
  moveAccount(confirmation: string): Promise<void> {
    return this.database.moveAccount(this.accountID, this.accountSubject, confirmation);
  }

  keepLocal(confirmation: string): Promise<void> {
    return this.database.keepLocal(this.accountID, this.accountSubject, confirmation);
  }

  /** Bind before queuing so an account switch invalidates an in-flight sync immediately. The database lock
   * serializes all engines (including other browser tabs); each mutation also checks the captured generation. */
  async syncNow(): Promise<SyncReport> {
    const report: RunReport = {...SyncReport.make(), networkErrors: new Set()};
    try {
      // An engine that has already seen the binding may only use it, never
      // suspend or rebind a different account during a retry.
      let binding: string;
      if (this.prepared) binding = await this.database.currentBinding(this.accountID, this.accountSubject);
      else {
        const result = await this.database.prepareAccount(this.accountID, this.accountSubject, false);
        this.prepared = true;
        if (result.kind !== "ready") throw new RemoteStoreError({ kind: "notSignedIn" });
        binding = result.binding;
      }
      const db = new SyncDatabase(this.database.database, binding);
      return await this.lock.run(async () => {
        const failed = new Set<string>();
        await db.checkBinding();
        const pulled = await this.pull(db, report, failed);
        if (!pulled) failed.add("document-pull-incomplete");
        const newlyPurged = pulled ? await db.clearExpiredRecordings(new Date(), failed) : [];
        await this.push(db, report, failed, new Set(newlyPurged), pulled, binding);
        const {networkErrors: _, ...counts} = report;
        return counts;
      });
    } catch (error) {
      SyncEngine.recordFailure(report, error);
      throw error;
    } finally {
      this.#networkErrors = [...report.networkErrors];
    }
  }

  /** The take's recording on this device, downloading it from Drive first if it was recorded elsewhere. */
  async ensureAudio(takeID: UUID): Promise<Blob> {
    const initial = await this.database.audioReference(takeID);
    if (!initial) throw StorageError.notFound();
    if (!initial.fileName) throw StorageError.noAudio();
    const local = await this.database.localAudio(initial);
    if (local) return local;

    const binding = await this.database.currentBinding(this.accountID, this.accountSubject);
    const db = new SyncDatabase(this.database.database, binding);
    const reference = await db.audioReference(takeID);
    if (!reference?.fileName) throw StorageError.noAudio();
    const name = reference.fileName;
    let file = reference.remoteFileID === undefined ? undefined : await this.remote.metadata(reference.remoteFileID);
    if (!file || !validAudio(file, takeID, name)) {
      await db.checkBinding();
      file = (await this.remote.list()).filter(candidate => validAudio(candidate, takeID, name)).sort(compareFileIDs)[0];
    }
    if (!file) throw StorageError.notFound();
    await db.checkBinding();
    return db.installAudio(reference, file.id, await this.remote.download(file));
  }

  // Pull

  /** Returns whether every temporary pull failure was resolved. */
  private async pull(db: SyncDatabase, report: RunReport, failedNames: Set<string>): Promise<boolean> {
    // Reconcile once on upgrade, including invalid files an earlier build skipped.
    const reconciled = await db.value(SyncEngine.canonicalRecordsKey) !== undefined
      && await db.value("documentNamespaceV1") !== undefined;
    const token = reconciled ? await db.value(SyncEngine.changesTokenKey) : undefined;
    const changes = await this.remote.changes(token);
    await db.checkBinding();
    const unreadable = await this.readUnreadable(db);
    const unresolved = await this.readUnreadable(db, SyncEngine.unresolvedAudioKey);
    const changed = new Map(changes.changed.map(file => [file.id, file]));
    const affected = new Set(changes.changed.map(file => file.name));
    const arrivedScripts = new Set<UUID>();
    const listing = new RemoteListing(this.remote);
    let failed = false;
    let retryDuplicates = false;
    const failedIDs = new Set<string>();
    const recordFailures = new Set<string>();
    const fail = (file: RemoteFile, error: unknown) => {
      SyncEngine.recordFailure(report, error);
      if (!failedIDs.has(file.id)) report.errors += 1;
      failedIDs.add(file.id);
      if (SyncEngine.isFormatError(error)) { unreadable.set(file.id, file); unresolved.delete(file.id); }
      else failed = true;
      addFailedNames(failedNames, file);
      if (error instanceof RetentionFormatError) failedNames.add(RecordKind.fileName("setting", retentionID));
      if (!SyncEngine.isAudio(file)) addFailedNames(recordFailures, file);
    };
    for (const id of changes.removedIDs) {
      const old = unreadable.get(id);
      if (old) affected.add(old.name);
      unreadable.delete(id);
      const audio = unresolved.get(id);
      if (audio) affected.add(audio.name);
      unresolved.delete(id);
      await db.forgetRemoteFile(id);
      this.uploaded.delete(id);
    }
    // The cursor may have passed these files many builds ago. Never skip their download based on timestamps.
    for (const file of new Map([...unresolved, ...unreadable]).values()) {
      affected.add(file.name);
      if (changed.has(file.id)) continue;
      try {
        await db.checkBinding();
        const current = await this.remote.metadata(file.id);
        if (current) { changed.set(current.id, current); affected.add(current.name); }
        else { unreadable.delete(file.id); unresolved.delete(file.id); await db.forgetRemoteFile(file.id); }
      } catch (error) { fail(file, error); }
    }
    // On incremental pulls, inspect siblings as well, including unchanged ones. An exact echo of
    // our own upload needs no download; other same-timestamp edits still require validation.
    const groups = new Map<string, RemoteFile[]>();
    for (const name of [...affected].sort()) {
      const files = [...changed.values()].filter(file => file.name === name);
      if (files.length === 1 && !unreadable.has(files[0]!.id) && !SyncEngine.isAudio(files[0]!)) {
        const file = files[0]!, echo = this.uploaded.get(file.id);
        this.uploaded.delete(file.id);
        const kind = recordKind(file), id = recordID(file);
        const local = kind && id ? await db.localVersion(kind, id) : undefined;
        if (echo && sameRemoteVersion(echo, file) && local?.remoteFileID === file.id) continue;
      }
      if (token !== undefined) {
        try {
          await db.checkBinding();
          const siblings = await listing.filesNamed(name);
          for (const sibling of siblings) if (!changed.has(sibling.id) && !failedIDs.has(sibling.id)) files.push(sibling);
        } catch (error) {
          SyncEngine.recordFailure(report, error);
          failed = true;
          if (files.length === 0) { failedNames.add(name); report.errors += 1; }
          else for (const file of files) fail(file, error);
          continue;
        }
      }
      groups.set(name, files.sort(compareFileIDs));
    }
    // If the remembered audio ID vanished, a surviving sibling must become the anchor.
    if (changes.removedIDs.length > 0) {
      try {
        await db.checkBinding();
        for (const file of await listing.all()) if (SyncEngine.isAudio(file) && !failedIDs.has(file.id)) {
          const group = groups.get(file.name) ?? [];
          if (!group.some(candidate => candidate.id === file.id)) group.push(file);
          groups.set(file.name, group);
        }
      } catch (error) {
        SyncEngine.recordFailure(report, error);
        failed = true;
        report.errors += 1;
      }
    }
    // Check metadata before applying any take: a mislabeled file may still identify it or its parent.
    for (const files of groups.values()) for (const file of files) {
      const kind = recordKind(file), id = recordID(file);
      try {
        if (SyncEngine.isAudio(file)) {
          if (!id || !validAudio(file, id, file.name.slice(6))) {
            await db.forgetRemoteFile(file.id);
            throw new SyncFormatError();
          }
        } else if (recordCandidate(file)) {
          if (!kind || !id) throw new SyncFormatError();
          validateRecordFile(file, kind, id);
        }
      } catch (error) { fail(file, error); }
    }
    try {
      // Mastery evidence needs the script's tokenization even on a fresh device.
      // Apply scripts first; settings still precede takes in the remaining name order.
      const orderedGroups = [...groups.entries()].sort(([a], [b]) =>
        Number(!a.startsWith("script-")) - Number(!b.startsWith("script-")));
      for (const [, files] of orderedGroups) {
        const readable: {file: RemoteFile; data: Uint8Array; envelope: ReturnType<typeof decodeEnvelope>}[] = [];
        for (const file of files) {
          if (SyncEngine.isAudio(file) || failedIDs.has(file.id)) continue;
          if (!recordCandidate(file)) { unreadable.delete(file.id); continue; }
          try {
            await db.checkBinding();
            const data = await this.remote.download(file);
            const envelope = validateEnvelope(data, file);
            unreadable.delete(file.id);
            readable.push({file, data, envelope});
          } catch (error) { fail(file, error); }
        }
        const canonical = readable[0]?.file.id;
        if (canonical && readable.some(r => immutableKind(r.envelope.kind))) {
          // Each valid sibling is evidence. Never choose a winner for conflicting immutable IDs.
          try {
            const result = await db.applyImmutableGroup(readable.map(r => r.data), canonical);
            if (result.outcome !== "kept") report.pulled += 1;
            if (result.corrupt) report.errors += 1;
          } catch (error) { for (const {file} of readable) fail(file, error); }
          continue;
        }
        const newest = readable.reduce<(typeof readable)[number] | undefined>((best, candidate) =>
          !best || SyncTime.parse(candidate.envelope.updatedAt)!.getTime() > SyncTime.parse(best.envelope.updatedAt)!.getTime() ? candidate : best, undefined);
        if (!canonical || !newest) continue;
        const {file, data, envelope} = newest;
        try {
          if (envelope.kind === "take") {
            const payload = envelope.payload as TakePayload;
            const local = await db.audioReference(envelope.id);
            if (local?.fileName !== undefined && local.fileName !== payload.audioFileName &&
                (failedNames.has(file.name) || failedNames.has(RecordKind.fileName("setting", retentionID)) || !await db.retentionIsValid() ||
                 failedNames.has(RecordKind.fileName("script", local.scriptID)) ||
                 failedNames.has(RecordKind.fileName("script", payload.scriptID)))) {
              // A readable purge can also be unsafe while a sibling or its parent is unreadable.
              unreadable.set(file.id, file);
              report.errors += 1;
              continue;
            }
          }
          const result = await db.apply(data, file.id, canonical);
          if (envelope.kind === "mastery" || envelope.kind === "judge") {
            // Concurrent POSTs can contain independent take evidence or judge answers on siblings.
            for (const sibling of readable) if (sibling.file.id !== file.id) {
              const merged = await db.apply(sibling.data, sibling.file.id, canonical);
              if (merged.outcome !== "kept") report.pulled += 1;
            }
          }
          if (result.outcome !== "kept") report.pulled += 1;
          if (result.outcome === "replacedLocalEdit") report.conflicts += 1;
          if (result.inserted && envelope.kind === "script") arrivedScripts.add(envelope.id);
          if (envelope.kind === "setting" && readable.length > 1 && !failedNames.has(file.name)) {
            // The newest setting must first be durably present on the canonical file.
            // Keep the cursor behind this group until that copy and duplicate cleanup succeed.
            if (file.id !== canonical || !await db.matchesLocal(data)) {
              retryDuplicates = true;
            } else {
              for (const duplicate of readable.slice(1)) {
                await db.checkBinding();
                const winner = await this.remote.metadata(canonical);
                const loser = await this.remote.metadata(duplicate.file.id);
                if (!loser) continue;
                if (!winner || !sameRemoteVersion(winner, file) || !sameRemoteVersion(loser, duplicate.file)
                    || !sameData(await this.remote.download(winner), data)
                    || !sameData(await this.remote.download(loser), duplicate.data)) {
                  retryDuplicates = true;
                  break;
                }
                await db.checkBinding();
                try { await this.remote.delete(loser); }
                catch (error) {
                  if (!(error instanceof RemoteStoreError && error.reason.kind === "notFound")) throw error;
                }
              }
            }
          }
        } catch (error) { fail(file, error); }
      }
    } catch (error) {
      await db.placeArrivedScripts(arrivedScripts).catch(() => undefined);
      throw error;
    }
    await db.placeArrivedScripts(arrivedScripts);
    for (const files of groups.values()) for (const file of files) {
      if (!SyncEngine.isAudio(file) || failedIDs.has(file.id)) continue;
      const takeID = recordID(file), name = file.name.slice(6);
      try {
        if (!takeID) throw new SyncFormatError();
        unreadable.delete(file.id);
        if (!recordFailures.has(RecordKind.fileName("take", takeID))
            && await db.setAudioRemoteFile(takeID, file.id, name, undefined, true)) {
          unresolved.delete(file.id);
        } else {
          unresolved.set(file.id, file);
          report.errors += 1;
        }
      } catch (error) { fail(file, error); }
    }
    for (const file of unreadable.values()) addFailedNames(failedNames, file);
    // Save quarantine before advancing the cursor, so a crash cannot lose the retry.
    await this.saveUnreadable(db, unreadable);
    await this.saveUnreadable(db, unresolved, SyncEngine.unresolvedAudioKey);
    if (!failed && !retryDuplicates) {
      await db.setValue(changes.nextToken, SyncEngine.changesTokenKey);
      await db.setValue("1", SyncEngine.canonicalRecordsKey);
      await db.setValue("1", "documentNamespaceV1");
    }
    return !failed;
  }

  // Push

  private async push(db: SyncDatabase, report: RunReport, failedNames: Set<string>, newlyPurged: ReadonlySet<string>, pulled: boolean, binding: string): Promise<void> {
    const listing = new RemoteListing(this.remote);
    for (const record of await db.outgoing()) {
      const name = RecordKind.fileName(record.kind, record.id);
      if (failedNames.has(name) || (immutableKind(record.kind) && failedNames.has("document-pull-incomplete"))) continue;
      try {
        if (record.kind === "take") {
          const audio = await db.audioReference(record.id);
          if (audio && audio.fileName === undefined && failedNames.has(RecordKind.fileName("script", audio.scriptID))) continue;
          if (audio?.remoteFileID && audio.fileName === undefined &&
              (failedNames.has(RecordKind.fileName("setting", retentionID)) || !await db.retentionIsValid())) continue;
        }
        await this.pushRecord(db, record, report, listing, failedNames);
      } catch (error) {
        SyncEngine.recordFailure(report, error);
        failedNames.add(name);
        if (error instanceof RetentionFormatError) failedNames.add(RecordKind.fileName("setting", retentionID));
        report.errors += 1;
      }
    }
    for (const audio of await db.droppedRemoteAudio()) {
      if (failedNames.has(RecordKind.fileName("setting", retentionID)) || !await db.retentionIsValid()) break;
      const fileID = audio.remoteFileID;
      if (fileID === undefined || failedNames.has(RecordKind.fileName("take", audio.takeID))
          || failedNames.has(RecordKind.fileName("script", audio.scriptID))) continue;
      try {
        await db.checkBinding();
        const files = await this.remote.list();
        const takeName = RecordKind.fileName("take", audio.takeID);
        let newest: {time: Date; payload: TakePayload; file: RemoteFile} | undefined;
        for (const file of files.filter(file => file.name === takeName).sort(compareFileIDs)) {
          const {envelope} = await this.readRecord(db, file, "take", audio.takeID, failedNames);
          const time = SyncTime.parse(envelope.updatedAt);
          if (!time) throw new SyncFormatError();
          if (!newest || time > newest.time) newest = {time, payload: envelope.payload as TakePayload, file};
        }
        if (!newest || newest.time < audio.updatedAt || newest.payload.audioFileName !== undefined) continue;
        const candidates = files.filter(file => SyncEngine.isAudio(file) && (recordID(file) === audio.takeID ||
          parseUUID(file.name.slice(6, 42)) === audio.takeID));
        for (const file of candidates) {
          if (!validAudio(file, audio.takeID, file.name.slice(6))) {
            await this.rememberUnreadable(db, file, failedNames);
            throw new SyncFormatError();
          }
        }
        await this.verifyRemoteRetention(db, files, failedNames);
        const pending = await db.parentPurge(audio.takeID);
        const version = newest.file.properties.parentPurge;
        const fileName = newest.file.properties.purgedAudio;
        const purge = pending ?? (version && fileName
          ? {scriptID: audio.scriptID, parentVersion: version, fileName} : undefined);
        if (purge) {
          if (!pulled || newlyPurged.has(purge.fileName)) continue;
          if (!AudioStore.isValidRecordingName(purge.fileName, audio.takeID)) throw new SyncFormatError();
          if (!await this.parentPurgeStillValid(db, purge, failedNames)) {
            if (pending || candidates.some(file => validAudio(file, audio.takeID, purge.fileName))) {
              await db.cancelParentPurge(audio.takeID, purge);
            }
            continue;
          }
          // A device which never played the recording may be deleting the only
          // copy. Persist its bytes before crossing the irreversible boundary.
          const source = candidates.find(file => validAudio(file, audio.takeID, purge.fileName));
          const hasBackup = await this.audioStore.fileExists(purge.fileName);
          if (!await db.stageParentPurgeBackup(audio, purge, !hasBackup && source ? await this.remote.download(source) : undefined)) continue;
          if (!await this.parentPurgeStillValid(db, purge, failedNames)) {
            await db.cancelParentPurge(audio.takeID, purge);
            continue;
          }
        }
        const current = await db.audioReference(audio.takeID);
        if (current?.fileName !== undefined || current?.remoteFileID !== fileID
            || SyncTime.millis(current.updatedAt) !== SyncTime.millis(audio.updatedAt)) continue;
        // Delete the remembered ID last so a partial deletion retains a retry anchor.
        for (const file of [...candidates.filter(file => file.id !== fileID), ...candidates.filter(file => file.id === fileID)]) {
          await db.checkBinding();
          try { await this.remote.delete(file); }
          catch (error) {
            if (!(error instanceof RemoteStoreError && error.reason.kind === "notFound")) throw error;
          }
        }
        // DELETE and parent restoration are different Drive operations.
        // Compensate a restore committed in that window from the staged bytes.
        if (purge && !await this.parentPurgeStillValid(db, purge, failedNames)) {
          await db.cancelParentPurge(audio.takeID, purge);
          continue;
        }
        await db.clearDroppedAudioRemoteFile(audio.takeID, fileID);
      } catch (error) {
        SyncEngine.recordFailure(report, error);
        report.errors += 1;
      }
    }
    for (const audio of await db.pendingAudio()) {
      const fileName = audio.fileName;
      if (fileName === undefined || failedNames.has(RecordKind.fileName("take", audio.takeID))
          || failedNames.has(SyncEngine.audioFileName(fileName))) continue;
      try {
        if (!await AppSettings.uploadRecordings(db.database)) break;
        const recording = await this.audioStore.read(fileName);
        if (!recording) continue;
        const data = new Uint8Array(await recording.arrayBuffer());
        await db.checkBinding();
        const existing = await listing.file(SyncEngine.audioFileName(fileName));
        if (existing) {
          if (!validAudio(existing, audio.takeID, fileName)) {
            await this.rememberUnreadable(db, existing, failedNames);
            throw new SyncFormatError();
          }
          await db.setAudioRemoteFile(audio.takeID, existing.id, fileName, audio);
          continue;
        }
        const current = await db.audioReference(audio.takeID);
        if (current?.fileName !== fileName || current.remoteFileID !== undefined
            || SyncTime.millis(current.updatedAt) !== SyncTime.millis(audio.updatedAt)) continue;
        // Admit the request while IndexedDB still holds the read transaction.
        // A consent change or account switch in another tab cannot commit between
        // these checks and dispatch. Do not hold a transaction across network I/O.
        const admitted = await db.database.withContext(["secrets", "syncState"], "readonly", async context => {
          // Same generation used by SyncDatabase.checkBinding().
          if ((await context.get("syncState", "remoteAccountGeneration"))?.value !== binding)
            throw new RemoteStoreError({ kind: "notSignedIn" });
          if (!await AppSettings.uploadRecordingsInContext(context)) return undefined;
          const response = this.remote.upload(
            SyncEngine.audioFileName(fileName), data, AudioStore.mimeType(fileName),
            { kind: "audio", id: audio.takeID.toLowerCase() }, undefined,
          );
          // A fast rejection can arrive before IndexedDB reports completion.
          void response.catch(() => undefined);
          return { response };
        });
        if (!admitted) break;
        const uploaded = await admitted.response;
        if (!validAudio(uploaded, audio.takeID, fileName)) throw new SyncFormatError();
        await db.setAudioRemoteFile(audio.takeID, uploaded.id, fileName, audio);
        report.pushed += 1;
      } catch (error) {
        SyncEngine.recordFailure(report, error);
        report.errors += 1;
      }
    }
  }

  private async pushRecord(db: SyncDatabase, record: OutgoingRecord, report: RunReport, listing: RemoteListing, failedNames: Set<string>): Promise<void> {
    if (record.kind === "setting") decodeEnvelope(record.envelope);
    let envelope = record.envelope;
    let updatedAt = record.updatedAt;
    let existing: RemoteFile | undefined;

    // Re-check the file right before replacing it, so a newer edit or tombstone from another device isn't overwritten.
    // Another device could still write in the moment between this check and the upload; that gap is accepted
    // (well under a second, and only the student's own devices write here).
    await db.checkBinding();
    const remembered = record.remoteFileID === undefined ? undefined : await this.remote.metadata(record.remoteFileID);
    await db.checkBinding();
    const name = RecordKind.fileName(record.kind, record.id);
    const candidates = await listing.filesNamed(name);
    if (remembered && !candidates.some(file => file.id === remembered.id)) candidates.push(remembered);
    const validated: {file: RemoteFile; data: Uint8Array; time: Date}[] = [];
    for (const candidate of candidates.sort(compareFileIDs)) {
      await db.checkBinding();
      const file = await this.remote.metadata(candidate.id);
      if (!file) continue;
      const {data, envelope: decoded} = await this.readRecord(db, file, record.kind, record.id, failedNames);
      const time = SyncTime.parse(decoded.updatedAt);
      if (!time) throw new SyncFormatError();
      validated.push({file, data, time});
    }
    const canonical = validated[0];
    if (immutableKind(record.kind)) {
      // An existing immutable file is acknowledged only after comparing its content.
      // A competing create can leave another physical file but cannot overwrite our bytes.
      if (canonical) {
        const result = await db.applyImmutableGroup(validated.map(candidate => candidate.data), canonical.file.id);
        if (result.outcome !== "kept") report.pulled += 1;
        if (result.corrupt) report.errors += 1;
        return;
      }
      const properties = {kind:record.kind,id:record.id.toLowerCase(),updatedAt:record.updatedAt.toISOString(),deleted:"0",schemaVersion:"1"};
      await db.checkBinding();
      const uploaded = await this.remote.upload(name,envelope,"application/json",properties,undefined);
      validateEnvelope(envelope,uploaded);
      await db.markUploaded(record.kind,record.id,updatedAt,uploaded.id);
      report.pushed += 1;
      return;
    }
    const newest = validated.reduce<typeof canonical>((best, candidate) => !best || candidate.time > best.time ? candidate : best, undefined);
    if (canonical && newest) {
      const {file: current, data: remoteData, time: currentTime} = canonical;
      const remoteTime = SyncTime.millis(currentTime);
      const localTime = SyncTime.millis(updatedAt);
      if (record.kind === "judge" || record.kind === "mastery") {
        // A sibling discovered after pull may contain independent learning data.
        // Merge every copy before replacing the canonical file.
        let changed = false;
        for (const candidate of [newest, ...validated.filter(candidate => candidate !== newest)]) {
          const result = await this.apply(db, candidate.data, candidate.file, current.id, failedNames);
          if (result.outcome !== "kept") {
            report.pulled += 1;
            if (candidate === newest && SyncTime.millis(newest.time) > localTime) report.conflicts += 1;
            changed = true;
          }
        }
        // The outgoing snapshot is stale after a merge. Publish it on the next sync.
        if (changed || SyncTime.millis(newest.time) > localTime) return;
      } else if (SyncTime.millis(newest.time) > localTime) {
        if ((await this.apply(db, newest.data, newest.file, current.id, failedNames)).outcome !== "kept") {
          report.pulled += 1;
          report.conflicts += 1;
        }
        return;
      }
      if (remoteTime === localTime) {
        if (await db.matchesLocal(remoteData)) {
          await db.markUploaded(record.kind, record.id, updatedAt, current.id);
          return;
        }
        if (record.kind === "setting") {
          await this.apply(db, remoteData, current, current.id, failedNames);
          return;
        }
        // Same time, different content: keep this device's version, stamped just after the remote one.
        const bumped = SyncTime.date(remoteTime + 1);
        const restamped = await db.restamp(record.kind, record.id, updatedAt, bumped);
        if (!restamped) return;
        envelope = restamped;
        updatedAt = bumped;
      }
      existing = current;
    }

    const purge = record.kind === "take" ? await db.parentPurge(record.id) : undefined;
    if (record.kind === "take" && newest &&
        (decodeEnvelope(newest.data).payload as TakePayload).audioFileName !== undefined &&
        (decodeEnvelope(envelope).payload as TakePayload).audioFileName === undefined) {
      if (failedNames.has(RecordKind.fileName("setting", retentionID)) || !await db.retentionIsValid()) return;
      await this.verifyRemoteRetention(db, await this.remote.list(), failedNames);
    }
    if (purge && !await this.parentPurgeStillValid(db, purge, failedNames)) {
      await db.cancelParentPurge(record.id, purge);
      return;
    }
    const properties = {
      kind: record.kind,
      id: record.id.toLowerCase(),
      updatedAt: SyncTime.text(updatedAt),
      deleted: record.deleted ? "1" : "0",
      ...(record.kind === "take" && (purge || existing?.properties.parentPurge || existing?.properties.purgedAudio)
        ? {parentPurge: purge?.parentVersion ?? "", purgedAudio: purge?.fileName ?? ""} : {}),
    };
    await db.checkBinding();
    const uploaded = await this.remote.upload(RecordKind.fileName(record.kind, record.id), envelope, "application/json", properties, existing);
    validateRecordFile(uploaded, record.kind, record.id);
    await db.markUploaded(record.kind, record.id, updatedAt, uploaded.id);
    this.uploaded.set(uploaded.id, uploaded);
    report.pushed += 1;
  }

  // Helpers

  /** Re-read every current parent sibling immediately before publishing or deleting a parent-only purge. */
  private async parentPurgeStillValid(db: SyncDatabase, purge: ParentPurge, failedNames: Set<string>): Promise<boolean> {
    if (failedNames.has(RecordKind.fileName("script", purge.scriptID)) || !await db.parentPurgeStillValid(purge, new Date())) return false;
    await db.checkBinding();
    const listing = await this.remote.list();
    await this.verifyRemoteRetention(db, listing, failedNames);
    const files = listing.filter(file => file.name === RecordKind.fileName("script", purge.scriptID)).sort(compareFileIDs);
    let newest: ReturnType<typeof decodeEnvelope> | undefined;
    for (const file of files) {
      const current = await this.remote.metadata(file.id);
      if (!current) continue;
      const {envelope} = await this.readRecord(db, current, "script", purge.scriptID, failedNames);
      if (!newest || SyncTime.parse(envelope.updatedAt)! > SyncTime.parse(newest.updatedAt)!) newest = envelope;
    }
    return newest?.updatedAt === purge.parentVersion && newest.deletedAt !== undefined
      && await db.parentPurgeStillValid(purge, new Date());
  }

  /** A retention change may have arrived after the pull. Revalidate the current
   * remote settings before publishing a drop or deleting any audio bytes. */
  private async verifyRemoteRetention(db: SyncDatabase, files: RemoteFile[], failedNames: Set<string>): Promise<void> {
    const name = RecordKind.fileName("setting", retentionID);
    let newest: {data: Uint8Array; time: number} | undefined;
    for (const file of [...files].sort(compareFileIDs)) {
      if (recordKind(file) !== "setting" && !file.name.startsWith("setting-")) continue;
      const id = recordID(file);
      if (!id) throw new RetentionFormatError();
      try {
        await db.checkBinding();
        const current = await this.remote.metadata(file.id);
        if (current) {
          const {data, envelope} = await this.readRecord(db, current, "setting", id, failedNames);
          if (id === retentionID) {
            const time = SyncTime.millis(SyncTime.parse(envelope.updatedAt)!);
            if (!newest || time > newest.time) newest = {data, time};
          }
        }
      } catch (error) {
        if (error instanceof RetentionFormatError || id === retentionID || file.name === name || !SyncEngine.isFormatError(error)) {
          failedNames.add(name);
          throw error;
        }
        // An unrelated, malformed setting has its own quarantine entry.
      }
    }
    // A valid but newer policy can revoke a purge just as an invalid policy can.
    // Defer destructive work until the next pull has reconciled that policy.
    if (newest) {
      const local = await db.localVersion("setting", retentionID);
      if ((!local || newest.time >= SyncTime.millis(local.updatedAt)) && !await db.matchesLocal(newest.data)) {
        failedNames.add(name);
        throw new Error("Recording retention changed during sync");
      }
    }
  }

  private async readUnreadable(db: SyncDatabase, key = SyncEngine.unreadableKey): Promise<Map<string, RemoteFile>> {
    const saved = await db.value(key);
    const files = saved === undefined ? [] : JSON.parse(saved) as (Omit<RemoteFile, "modifiedAt"> & {modifiedAt: string})[];
    return new Map(files.map(file => [file.id, {...file, modifiedAt: new Date(file.modifiedAt)}]));
  }

  private async saveUnreadable(db: SyncDatabase, files: ReadonlyMap<string, RemoteFile>, key = SyncEngine.unreadableKey): Promise<void> {
    await db.setValue(JSON.stringify([...files.values()]), key);
  }

  private async rememberUnreadable(db: SyncDatabase, file: RemoteFile, failedNames: Set<string>): Promise<void> {
    const files = await this.readUnreadable(db);
    files.set(file.id, file);
    await this.saveUnreadable(db, files);
    addFailedNames(failedNames, file);
  }

  private async readRecord(db: SyncDatabase, file: RemoteFile, kind: RecordKind, id: UUID, failedNames: Set<string>) {
    try {
      validateRecordFile(file, kind, id);
      await db.checkBinding();
      const data = await this.remote.download(file);
      return {data, envelope: validateEnvelope(data, file)};
    } catch (error) {
      if (SyncEngine.isFormatError(error)) await this.rememberUnreadable(db, file, failedNames);
      if (error instanceof RetentionFormatError) failedNames.add(RecordKind.fileName("setting", retentionID));
      throw error;
    }
  }

  private async apply(db: SyncDatabase, data: Uint8Array, file: RemoteFile, canonicalFileID: string, failedNames: Set<string>): Promise<ApplyResult> {
    const envelope = validateEnvelope(data, file);
    if (envelope.kind === "take") {
      const local = await db.audioReference(envelope.id);
      if (local?.fileName !== undefined && local.fileName !== (envelope.payload as TakePayload).audioFileName
          && (failedNames.has(RecordKind.fileName("setting", retentionID)) || !await db.retentionIsValid())) {
        await this.rememberUnreadable(db, file, failedNames);
        throw new RetentionFormatError();
      }
    }
    return db.apply(data, file.id, canonicalFileID);
  }

  private static recordFailure(report: RunReport, error: unknown): void {
    if (!(error instanceof RemoteStoreError)) return;
    if (error.reason.kind === "unauthorized" || error.reason.kind === "notSignedIn") throw error;
    if (error.reason.kind === "network") {
      report.networkErrors.add(error.reason.message);
    }
  }

  private static isFormatError(error: unknown): boolean {
    return error instanceof SyncFormatError || error instanceof DecodingError;
  }

  static audioFileName(localFileName: string): string {
    return `audio-${localFileName}`;
  }

  private static isAudio(file: RemoteFile): boolean {
    if (file.name.startsWith("document-v1-") || file.name.startsWith("documentop-v1-")) return false;
    return file.properties.kind === "audio" || file.name.startsWith("audio-");
  }
}

// RemoteFile helpers.

/** From the file's properties, falling back to its name (`script-<uuid>.json`). */
export function recordKind(file: RemoteFile): RecordKind | undefined {
  if (file.name.startsWith("document-v1-")) return "document";
  if (file.name.startsWith("documentop-v1-")) return "documentop";
  const dash = file.name.indexOf("-");
  return RecordKind.make(property(file, "kind") ?? (dash < 0 ? file.name : file.name.slice(0, dash)));
}

export function recordID(file: RemoteFile): UUID | undefined {
  const id = property(file, "id");
  if (id !== undefined) return parseUUID(id);
  const dash = file.name.indexOf("-");
  if (dash < 0) return undefined;
  if (file.name.startsWith("document-v1-") || file.name.startsWith("documentop-v1-"))
    return parseUUID(file.name.slice(dash + 4, dash + 40));
  return parseUUID(file.name.slice(dash + 1, dash + 1 + 36));
}

export function recordUpdatedAt(file: RemoteFile): Date | undefined {
  const text = property(file, "updatedAt");
  return text === undefined ? undefined : SyncTime.parse(text);
}

function property(file: RemoteFile, key: string): string | undefined {
  return Object.hasOwn(file.properties, key) ? file.properties[key] : undefined;
}

/** Drive's file listing, fetched at most once per push: a record or recording with no remembered file is looked up by
 *  its canonical name, so a file another engine created is replaced instead of duplicated. */
class RemoteListing {
  readonly #remote: RemoteStore;
  #files: Promise<RemoteFile[]> | undefined;
  constructor(remote: RemoteStore) { this.#remote = remote; }
  invalidate(): void { this.#files = undefined; }
  all(): Promise<RemoteFile[]> { return this.#files ??= this.#remote.list(); }
  async filesNamed(name: string): Promise<RemoteFile[]> {
    return (await this.all()).filter(file => file.name === name).sort(compareFileIDs);
  }
  async file(name: string): Promise<RemoteFile | undefined> { return (await this.filesNamed(name))[0]; }
}

function compareFileIDs(a: RemoteFile, b: RemoteFile): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function sameData(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

/** Injected in tests; the browser lock is origin/database scoped, including distinct tabs and connections. */
export interface SyncLock {
  run<T>(body: () => Promise<T>): Promise<T>;
}

const queues = new WeakMap<IDBDatabase, Promise<unknown>>();
function defaultLock(container: CoachDatabase): SyncLock {
  const locks = globalThis.navigator?.locks;
  // A page or a worker; Node's fake databases (tests) are independent objects and use the queue below.
  const browser = typeof window !== "undefined" || "WorkerGlobalScope" in globalThis;
  if (browser && locks) return { run: <T>(body: () => Promise<T>) => locks.request("storage-sync:" + container.db.name, body) };
  // Node's fake databases are independent objects. A browser without Web Locks must not silently race other tabs.
  if (browser) return { run: async () => { throw new Error("Web Locks is required for safe sync"); } };
  return {
    run<T>(body: () => Promise<T>): Promise<T> {
      const task = (queues.get(container.db) ?? Promise.resolve()).catch(() => undefined).then(body);
      queues.set(container.db, task);
      const cleanup = () => { if (queues.get(container.db) === task) queues.delete(container.db); };
      void task.then(cleanup, cleanup);
      return task;
    },
  };
}

function addFailedNames(names: Set<string>, file: RemoteFile): void {
  names.add(file.name);
  const kind = recordKind(file), id = recordID(file);
  if (kind && id) names.add(RecordKind.fileName(kind, id));
  if (file.name.startsWith("audio-") || file.properties.kind === "audio") {
    if (id) names.add(RecordKind.fileName("take", id));
    const nameID = parseUUID(file.name.slice(6, 42));
    if (nameID) names.add(RecordKind.fileName("take", nameID));
  }
}

function recordCandidate(file: RemoteFile): boolean {
  const dash = file.name.indexOf("-");
  return recordKind(file) !== undefined || RecordKind.make(file.name.slice(0, dash)) !== undefined
    || (file.name.endsWith(".json") && parseUUID(file.name.slice(dash + 1, dash + 37)) !== undefined);
}

function sameRemoteVersion(a: RemoteFile, b: RemoteFile): boolean {
  return a.name === b.name && a.modifiedAt.getTime() === b.modifiedAt.getTime() && a.size === b.size
    && Object.keys(a.properties).length === Object.keys(b.properties).length
    && Object.keys(a.properties).every(key => a.properties[key] === b.properties[key]);
}

function validateRecordFile(file: RemoteFile, kind: RecordKind, id: UUID): void {
  if (recordKind(file) !== kind || recordID(file) !== id || file.name !== RecordKind.fileName(kind, id)) throw new SyncFormatError();
  if (immutableKind(kind) && (file.properties.kind !== kind || file.properties.id !== id.toLowerCase() ||
      file.properties.deleted !== "0" || file.properties.schemaVersion !== "1" || !file.properties.updatedAt)) throw new SyncFormatError();
}

function validateEnvelope(data: Uint8Array, file: RemoteFile): ReturnType<typeof decodeEnvelope> {
  const envelope = decodeEnvelope(data);
  validateRecordFile(file, envelope.kind, envelope.id);
  const time = recordUpdatedAt(file);
  const envelopeTime = SyncTime.parse(envelope.updatedAt);
  if (immutableKind(envelope.kind) && file.properties.updatedAt !== envelope.updatedAt) throw new SyncFormatError();
  if (!envelopeTime || (envelope.deletedAt !== undefined && !SyncTime.parse(envelope.deletedAt))
      || (property(file, "updatedAt") !== undefined && time?.getTime() !== envelopeTime.getTime())) {
    throw new SyncFormatError();
  }
  return envelope;
}

function validAudio(file: RemoteFile, takeID: UUID, name: string): boolean {
  return AudioStore.isValidRecordingName(name, takeID) && file.name === SyncEngine.audioFileName(name)
    && (property(file, "kind") ?? "audio") === "audio" && recordID(file) === takeID;
}
