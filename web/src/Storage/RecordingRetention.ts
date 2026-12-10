import { decodeJSONBytes } from "../Support/JSONCoding.ts";
import { AppSettings, Recordings } from "./AppSettings.ts";
import { SettingRecord, type Context } from "./Schema.ts";

export const retentionKey = "recordings.clearDeletedAfterDays";
export const retentionID = SettingRecord.id(retentionKey);

/** Null means keep forever. Invalid values never authorize destructive cleanup. */
export function validRetention(value: unknown): boolean {
  return value === null || (typeof value === "number" && Number.isSafeInteger(value) && value >= 0);
}

export async function retentionIsValid(context: Context): Promise<boolean> {
  for (const record of await context.all("setting")) {
    if (record.deletedAt !== undefined || (record.key !== retentionKey && record.id !== retentionID)) continue;
    if (record.id !== retentionID || record.key !== retentionKey) return false;
    try { if (!validRetention(decodeJSONBytes(record.valueData))) return false; }
    catch { return false; }
  }
  return true;
}

export async function safeRecordingCutoff(context: Context, now: Date): Promise<Date | undefined> {
  if (!await retentionIsValid(context)) return undefined;
  const recordings = (await AppSettings.load(context)).recordings;
  if (recordings.clearDeletedAfterDays !== undefined && !validRetention(recordings.clearDeletedAfterDays)) return undefined;
  return Recordings.clearingCutoff(recordings, now);
}
