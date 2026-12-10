// Takes and their recordings. A recording arrives as a Blob, which the AudioStore keeps.
import { TakeDetail, TakeMode, TakeReport } from "../RehearsalAnalysis/index.ts";
import { FadeSettings } from "../Memorise/index.ts";
import { ScriptDocument } from "../ScriptModel/index.ts";
import { comparePreciseDates, DecodingError, encodeDate, encodePreciseDate } from "../Support/JSONCoding.ts";
import type { UUID } from "../Support/UUID.ts";
import { AppSettings } from "./AppSettings.ts";
import { safeRecordingCutoff } from "./RecordingRetention.ts";
import { AudioStore } from "./AudioStore.ts";
import { requestResult, type CoachDatabase, type Context, type TakeRecord } from "./Schema.ts";
import { canonicalTakeDetail, touch } from "./SyncedModel.ts";
import { scriptOf } from "./ScriptRepository.ts";
import { JSONCoding, StorageError, StoredMastery, SyncTime, type StoredTake } from "./Values.ts";

export class TakeRepository {
  readonly database: CoachDatabase;
  private readonly audioStore: AudioStore;

  constructor(database: CoachDatabase, audioStore: AudioStore) {
    this.database = database;
    this.audioStore = audioStore;
  }

  /** Stores a finished take and applies its mastery outcomes to the durable history in one transaction.
   *  A rehearsal must start from that stored history. Callers do not save its precomputed mastery again.
   *  The recording `audio` goes into the audio store, or is dropped when `AppSettings.recordings.keepAudio` is off. */
  async save(detail: TakeDetail, report: TakeReport, audio: Blob | undefined): Promise<StoredTake> {
    // Validate even when retention is off: an unsupported recording must not be silently discarded. The bytes are
    // read before the transaction opens, which a non-IndexedDB await would commit.
    let fileName: string | undefined;
    let invalid: unknown;
    try {
      fileName = audio && AudioStore.recordingName(audio, detail.id);
    } catch (error) {
      invalid = error;
    }
    const recording = audio && fileName !== undefined ? await AudioStore.stored(audio) : undefined;
    return this.database.withContext(["take", "recordings", "setting", "script", "settings", "mastery"], "readwrite", async (context) => {
      const existing = await context.get("take", detail.id);
      if (existing) {
        if (!readableTake(existing)) throw StorageError.notFound();
        return takeValue(existing);
      }
      if (invalid !== undefined) throw invalid;
      const keepAudio = (await AppSettings.load(context)).recordings.keepAudio;
      const saved: TakeDetail = { ...detail };
      saved.audioFileName = undefined;
      if (recording && fileName !== undefined && keepAudio) {
        await AudioStore.put(context, fileName, recording);
        saved.audioFileName = fileName;
      }
      const seconds = encodePreciseDate(saved.startedAt, saved.startedAtReferenceSeconds);
      const record: TakeRecord = {
        id: saved.id, scriptID: saved.scriptID, revisionRaw: saved.revision, startedAt: saved.startedAt,
        ...(seconds === encodeDate(saved.startedAt) ? {} : { startedAtReferenceSeconds: seconds }),
        duration: saved.duration, modeData: JSONCoding.encode(TakeMode.encode(saved.mode)),
        detailData: JSONCoding.encode(TakeDetail.encode(saved)), reportData: JSONCoding.encode(TakeReport.encode(report)),
        audioFileName: saved.audioFileName, fromMemory: report.fromMemory, accuracy: report.accuracy,
        updatedAt: SyncTime.now(), needsUpload: true,
      };
      await context.put("take", record);
      // A unique take and its learning evidence commit together. A retry returns
      // above, so the outcomes can never count twice.
      if (TakeMode.updatesMastery(saved.mode)) await applyTakeMastery(saved, context);
      return takeValue(record);
    });
  }

  /** The script's takes, newest first, without deleted ones. */
  takes(scriptID: UUID): Promise<StoredTake[]> {
    return this.records(scriptID, false, undefined, takeValue);
  }

  /** Deleted takes that can still be restored, newest first. */
  deletedTakes(scriptID: UUID): Promise<StoredTake[]> {
    return this.records(scriptID, true, undefined, takeValue);
  }

  detail(id: UUID): Promise<TakeDetail | undefined> {
    return this.read(id, (record) => JSONCoding.decode(TakeDetail.decode, canonicalTakeDetail(record.detailData, record.audioFileName)));
  }

  report(id: UUID): Promise<TakeReport | undefined> {
    return this.read(id, (record) => JSONCoding.decode(TakeReport.decode, record.reportData));
  }

  /** The take's recording if it is on this device. Recordings from other devices download
   *  through `SyncEngine.ensureAudio`. */
  async localAudio(takeID: UUID): Promise<Blob | undefined> {
    const name = await this.read(takeID, (record) => record.audioFileName);
    return name === undefined ? undefined : this.audioStore.read(name);
  }

  delete(id: UUID): Promise<void> {
    return this.mutate(id, (record) => {
      record.deletedAt = SyncTime.now();
    });
  }

  restore(id: UUID): Promise<void> {
    return this.mutate(id, (record) => {
      record.deletedAt = undefined;
    });
  }

  /** Clears recordings deleted longer ago than `AppSettings.recordings.clearDeletedAfterDays`. Only for a device
   *  that doesn't sync: `SyncEngine.syncNow()` does this itself, after pulling, so a restore made on another device wins. */
  async clearExpiredRecordings(now: Date = new Date()): Promise<number> {
    return this.database.withContext(["setting", "script", "take", "recordings"], "readwrite", async context => {
      const cutoff = await safeRecordingCutoff(context, now);
      if (cutoff === undefined) return 0;
      const removed = await purgeRecordings(cutoff, context);
      for (const name of removed) await requestResult(context.transaction.objectStore("recordings").delete(AudioStore.safeName(name)));
      return removed.length;
    });
  }

  /** Removes the recordings of takes deleted on or before `date`, and of every take of a script deleted on or before
   *  then. The takes stay restorable, without audio. Returns how many recordings were removed. */
  async purgeDeletedRecordings(deletedBefore: Date): Promise<number> {
    const removed = await this.database.withContext(["script", "take"], "readwrite", (context) => purgeRecordings(deletedBefore, context));
    for (const name of removed) await this.audioStore.remove(name);
    return removed.length;
  }

  /** Detail and report of the newest takes that aren't deleted, for the coach. */
  recentDetails(scriptID: UUID, limit: number): Promise<TakeDetailAndReport[]> {
    return this.records(scriptID, false, limit, detailAndReport);
  }

  detailAndReport(id: UUID): Promise<TakeDetailAndReport | undefined> {
    return this.read(id, detailAndReport);
  }

  private read<T>(id: UUID, body: (record: TakeRecord) => T): Promise<T | undefined> {
    return this.database.withContext(["take"], "readwrite", async (context) => {
      const record = await context.get("take", id);
      if (!record || !await quarantineIfUnreadable(record, context)) return undefined;
      return body(record);
    });
  }

  private async records<T>(scriptID: UUID, deleted: boolean, limit: number | undefined, transform: (record: TakeRecord) => T): Promise<T[]> {
    const records = await this.database.withContext(["take"], "readwrite", async context => {
      const readable: TakeRecord[] = [];
      for (const record of await context.allWhere("take", "scriptID", scriptID)) {
        if (await quarantineIfUnreadable(record, context)) readable.push(record);
      }
      return readable;
    });
    const matching = records
      .filter((record) => (record.deletedAt !== undefined) === deleted)
      .sort((a, b) => comparePreciseDates(b.startedAt, b.startedAtReferenceSeconds, a.startedAt, a.startedAtReferenceSeconds));
    return (limit === undefined ? matching : matching.slice(0, limit)).map(transform);
  }

  private mutate(id: UUID, change: (record: TakeRecord) => void): Promise<void> {
    return this.database.withContext(["take"], "readwrite", async (context) => {
      const record = await context.get("take", id);
      if (!record || !readableTake(record)) throw StorageError.notFound();
      change(record);
      touch(record);
      await context.put("take", record);
    });
  }
}

async function applyTakeMastery(detail: TakeDetail, context: Context): Promise<void> {
  const script = await context.get("script", detail.scriptID);
  if (!script) return;
  const document = new ScriptDocument(scriptOf(script));
  const tokenTexts = document.tokens.map(token => token.text);
  if (document.revision !== detail.revision || detail.outcomes.length !== tokenTexts.length
      || (detail.tokenTexts && detail.tokenTexts.some((text, index) => text !== tokenTexts[index]))) return;
  const stored = await context.get("mastery", detail.scriptID);
  const current = stored && JSONCoding.decode(StoredMastery.decode, stored.masteryData);
  const settings = await context.get("settings", detail.scriptID);
  const fade = settings?.fadeSettingsData ? JSONCoding.decode(FadeSettings.decode, settings.fadeSettingsData) : FadeSettings.default;
  const masteryData = JSONCoding.encode(StoredMastery.encode(StoredMastery.applyingTake(current, document, detail.id, detail.outcomes, fade, SyncTime.now())));
  const record = stored ?? {id: detail.scriptID, masteryData, updatedAt: SyncTime.now(), needsUpload: true};
  record.masteryData = masteryData;
  touch(record);
  await context.put("mastery", record);
}

export interface TakeDetailAndReport {
  detail: TakeDetail;
  report: TakeReport;
}

function detailAndReport(record: TakeRecord): TakeDetailAndReport {
  return {
    detail: JSONCoding.decode(TakeDetail.decode, canonicalTakeDetail(record.detailData, record.audioFileName)),
    report: JSONCoding.decode(TakeReport.decode, record.reportData),
  };
}

/** A single damaged row must not poison history, coaching, sync or recording cleanup. */
export function readableTake(record: TakeRecord): boolean {
  if (record.quarantined) return false;
  try {
    takeValue(record);
    detailAndReport(record);
    return true;
  } catch (error) {
    if (error instanceof DecodingError) return false;
    throw error;
  }
}

async function quarantineIfUnreadable(record: TakeRecord, context: Context): Promise<boolean> {
  if (readableTake(record)) return true;
  if (!record.quarantined) {
    record.quarantined = true;
    await context.put("take", record);
  }
  return false;
}

/** Clears the recording of each take deleted on or before `date`, or whose
 *  script was, and returns their file names. Needs the "script" and "take" stores. */
export async function purgeRecordings(date: Date, context: Context): Promise<string[]> {
  const goneScripts = new Set(
    (await context.all("script"))
      .filter((script) => script.deletedAt !== undefined && script.deletedAt.getTime() <= date.getTime())
      .map((script) => script.id),
  );
  const names: string[] = [];
  for (const take of await context.all("take")) {
    if (!readableTake(take)) continue;
    const name = take.audioFileName;
    if (name === undefined) continue;
    const deleted = take.deletedAt !== undefined && take.deletedAt.getTime() <= date.getTime();
    if (!deleted && !goneScripts.has(take.scriptID)) continue;
    names.push(name);
    take.audioFileName = undefined;
    take.detailData = canonicalTakeDetail(take.detailData, undefined);
    touch(take);
    await context.put("take", take);
  }
  return names;
}

/** The take a record holds. */
export function takeValue(record: TakeRecord): StoredTake {
  return {
    id: record.id, scriptID: record.scriptID, revision: record.revisionRaw,
    mode: JSONCoding.decode(TakeMode.decode, record.modeData), startedAt: record.startedAt, duration: record.duration,
    fromMemory: record.fromMemory, accuracy: record.accuracy, hasAudio: record.audioFileName !== undefined, deletedAt: record.deletedAt,
  };
}
