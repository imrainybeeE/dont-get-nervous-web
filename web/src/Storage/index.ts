// Storage: local records, sync and settings.
// - Schema.ts: one IndexedDB database with a store per record kind (named by RecordKind), "syncState", "recordings"
//   and "secrets". `CoachDatabase.withContext` runs one IndexedDB transaction per unit of work.
// - AudioStore.ts: recordings as bytes in the "recordings" store (not Blobs, which Safari Private Browsing cannot
//   store). `TakeRepository.localAudio` and `SyncEngine.ensureAudio` return a Blob, and `TakeRepository.save` takes one.
// - SecretVault.ts: the device-only "secrets" store. `SecretItem` also backs GoogleSync's token storage;
//   `DeviceSecretStore.open` loads keys up front for the synchronous `secret` snapshot, and the providers call
//   `readSecret`.
// - DocumentRecords, DocumentProjection, DocumentMigration and DocumentRepository: immutable document grouping and
//   tab metadata, in their own wire kinds.
// - Backup.ts and BackupError.ts: backup files; the error is apart so the app's first page doesn't load backups.
export * from "./Types.ts";
export { AI, AppSettings, NewScripts, Recordings, SettingsRepository } from "./AppSettings.ts";
export { AudioStore } from "./AudioStore.ts";
export { Backup, type BackupImportResult } from "./Backup.ts";
export { BackupError } from "./BackupError.ts";
export { Persistence, type PersistenceStorage, type PersistenceStatus } from "./Persistence.ts";
export { ChatRepository } from "./ChatRepository.ts";
export * from "./DocumentRepository.ts";
export { InMemoryRemoteStore, type Operation } from "./InMemoryRemoteStore.ts";
export { JudgeRepository, JudgeSession } from "./JudgeRepository.ts";
export { SecretVaultError, SecretItem, DeviceSecretStore, type SecretVaultErrorReason } from "./SecretVault.ts";
export { CoachDatabase, CoachStore, type DocumentChannelFactory } from "./Schema.ts";
export { ScriptRepository } from "./ScriptRepository.ts";
export { StoredCoachToolbox } from "./StoredCoachToolbox.ts";
export { SyncEngine, SyncReport, type SyncLock } from "./SyncEngine.ts";
export { syncEverBound } from "./SyncDatabase.ts";
export { TakeRepository } from "./TakeRepository.ts";
export { StorageError, StoredScript, type ChatThread, type StorageErrorReason, type StoredTake } from "./Values.ts";
