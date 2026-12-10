// Shared contract: Storage's sync engine talks to a RemoteStore; GoogleSync implements it with Google Drive.

/** A file in the app's private sync space (Google Drive's hidden app-data folder). */
export interface RemoteFile {
  /** Provider file ID. */
  id: string;
  /** Unique within the sync space, e.g. "script-<uuid>.json". */
  name: string;
  modifiedAt: Date;
  size?: number | undefined;
  /** Small string metadata stored with the file (record kind, record ID, updatedAt, deleted flag). */
  properties: Record<string, string>;
}

export interface RemoteChanges {
  changed: RemoteFile[];
  removedIDs: string[];
  /** Pass back to `changes(since)` next time. */
  nextToken: string;
}

export type RemoteStoreErrorReason =
  | { kind: "notSignedIn" }
  /** Sign-in expired or was revoked; the user must sign in again. */
  | { kind: "unauthorized" }
  | { kind: "quotaExceeded" }
  | { kind: "notFound" }
  | { kind: "network"; message: string }
  | { kind: "server"; status: number; message: string };

export class RemoteStoreError extends Error {
  readonly reason: RemoteStoreErrorReason;
  constructor(reason: RemoteStoreErrorReason) {
    super(`RemoteStoreError.${reason.kind}${"message" in reason ? `: ${reason.message}` : ""}`);
    this.name = "RemoteStoreError";
    this.reason = reason;
  }
}

export interface RemoteStore {
  /** Every file in the sync space. */
  list(): Promise<RemoteFile[]>;
  /** Files changed since a token from an earlier call; undefined returns everything with a fresh token. */
  changes(since: string | undefined): Promise<RemoteChanges>;
  /** One file's current metadata, or undefined if it no longer exists. Used to re-check a file just before replacing
   *  it. */
  metadata(id: string): Promise<RemoteFile | undefined>;
  download(file: RemoteFile): Promise<Uint8Array>;
  /** Creates a file, or replaces `existing`'s content and properties. */
  upload(name: string, data: Uint8Array, mimeType: string, properties: Record<string, string>, existing: RemoteFile | undefined): Promise<RemoteFile>;
  delete(file: RemoteFile): Promise<void>;
}
