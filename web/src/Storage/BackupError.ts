// Like Backup.ts: apart so the app can recognise a backup error without loading backups.
export class BackupError extends Error {
  constructor(message: string) { super(message); this.name = "BackupError"; }
}
