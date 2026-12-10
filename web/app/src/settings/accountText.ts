import type { AccountSnapshot, BackupImportResult, PersistenceStatus } from "../data/account.ts";

export function syncText({ syncEnabled, sync }: Pick<AccountSnapshot, "syncEnabled" | "sync">): string {
  if (!syncEnabled) return "Sync is off.";
  switch (sync.kind) {
    case "syncing": return "Syncing…";
    case "error": return "The last sync didn't finish.";
    case "idle": return "Sync is on.";
    case "complete": {
      const { pushed, pulled, conflicts } = sync.report;
      const parts = [pushed && `${pushed} sent`, pulled && `${pulled} received`,
        conflicts && `${conflicts} ${conflicts === 1 ? "edit" : "edits"} replaced by a newer one`].filter(Boolean);
      return parts.length ? `Synced: ${parts.join(", ")}.` : "Up to date.";
    }
  }
}

/** Safari itself, not another browser that names Safari in its user agent. */
export function isSafari(userAgent: string): boolean {
  return /Safari\//.test(userAgent) && !/Chrome|Chromium|CriOS|FxiOS|EdgiOS|Edg\/|OPR\/|Android/.test(userAgent);
}

/** `sync` is whether this copy of the app can sign in to Drive at all; never offer a way out that can't work. */
export function persistenceText(persistence: Readonly<PersistenceStatus> | undefined, { safari, sync }: { safari: boolean; sync: boolean }): string | undefined {
  switch (persistence?.status) {
    case "atRisk": return safari
      ? `Safari can clear the app's data if you don't open it for a while. Add the app to your Home Screen${sync ? ", or sign in to sync," : ""} to keep it safe.`
      : `Your browser can clear the app's data when the device runs low on space. To keep it safe, choose Keep my data on this device${sync ? ", or sign in to sync" : ""}.`;
    case "protected": return "This browser keeps the app's data on this device.";
    case "synced": return "Your speeches are also kept in your Google Drive.";
    default: return undefined;
  }
}

/** When the browser says no to keeping the app's data: what usually changes its mind, and what keeps the data safe meanwhile. */
export function persistenceRefusedText({ safari, sync }: { safari: boolean; sync: boolean }): string {
  return `Your browser said no for now. ${safari ? "Adding the app to your Home Screen" : "Installing or bookmarking the app"} usually helps. Until then, download a backup now and then${sync ? ", or sign in to sync" : ""}.`;
}

export function restoredText({ inserted, updated }: BackupImportResult): string {
  const changed = inserted + updated;
  return changed ? `Restored ${changed} ${changed === 1 ? "item" : "items"} from the backup.` : "Everything in that backup was already here.";
}

/** Why a restore failed. The backup's own reasons are for real backups; anything else (a web page, another app's file)
 * is simply not one. A backup names its format inside, so a damaged or cut-off one still does. */
export function restoreFailureText(fileText: string, error: unknown): string {
  if (!/"format"\s*:\s*"dontgetnervous-backup"/.test(fileText)) return "This isn't a don't get nervous! backup file. Choose one made with Download a backup.";
  return error instanceof Error ? error.message : "Couldn't complete that.";
}

export const backupFileName = (date: Date) => `dgn-backup-${date.toISOString().slice(0, 10)}.json`;
