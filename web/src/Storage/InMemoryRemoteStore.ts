import { compareCanonicalStrings } from "../Support/JSONCoding.ts";
import { RemoteStoreError, type RemoteChanges, type RemoteFile, type RemoteStore } from "./Types.ts";

export type Operation = "list" | "changes" | "metadata" | "download" | "upload" | "delete";

/** A `RemoteStore` in memory, for tests and previews. Several sync engines can share one to act as several devices.
 *  Files and data are copied in and out. */
export class InMemoryRemoteStore implements RemoteStore {
  private readonly files = new Map<string, { file: RemoteFile; data: Uint8Array }>();
  /** File IDs in the order they changed; a token is a position in this log. */
  private readonly changeLog: string[] = [];
  private nextFileNumber = 1;
  private failure: RemoteStoreError | undefined;
  private readonly pendingActions = new Map<Operation, (() => Promise<void>)[]>();
  private readonly performed: Operation[] = [];

  get operations(): Operation[] {
    return [...this.performed];
  }

  /** Runs `action` once, at the start of the next `operation`, before it reads or writes anything.
   *  Tests use it to slip another device's write between a check and an upload. */
  beforeNext(operation: Operation, action: () => Promise<void>): void {
    const actions = this.pendingActions.get(operation) ?? [];
    actions.push(action);
    this.pendingActions.set(operation, actions);
  }

  /** Makes every call throw `error` (undefined to stop). */
  failAll(error: RemoteStoreError | undefined): void {
    this.failure = error;
  }

  get allFiles(): RemoteFile[] {
    return [...this.files.values()].map((entry) => copy(entry.file)).sort((a, b) => compareCanonicalStrings(a.name, b.name));
  }

  content(ofFileNamed: string): Uint8Array | undefined {
    for (const entry of this.files.values()) if (entry.file.name === ofFileNamed) return entry.data.slice();
    return undefined;
  }

  async list(): Promise<RemoteFile[]> {
    await this.begin("list");
    return this.allFiles;
  }

  async changes(since: string | undefined): Promise<RemoteChanges> {
    await this.begin("changes");
    const end = String(this.changeLog.length);
    if (since === undefined) return { changed: this.allFiles, removedIDs: [], nextToken: end };
    const start = /^[+-]?[0-9]+$/.test(since) ? Number(since) : undefined;
    if (start === undefined || start < 0 || start > this.changeLog.length) {
      throw new RemoteStoreError({ kind: "server", status: 400, message: "Bad token" });
    }
    const seen = new Set<string>();
    const changed: RemoteFile[] = [];
    const removed: string[] = [];
    for (const id of this.changeLog.slice(start)) {
      if (seen.has(id)) continue;
      seen.add(id);
      const entry = this.files.get(id);
      if (entry) changed.push(copy(entry.file));
      else removed.push(id);
    }
    return { changed, removedIDs: removed, nextToken: end };
  }

  async metadata(id: string): Promise<RemoteFile | undefined> {
    await this.begin("metadata");
    const entry = this.files.get(id);
    return entry && copy(entry.file);
  }

  async download(file: RemoteFile): Promise<Uint8Array> {
    await this.begin("download");
    const entry = this.files.get(file.id);
    if (!entry) throw new RemoteStoreError({ kind: "notFound" });
    return entry.data.slice();
  }

  async upload(
    name: string, data: Uint8Array, _mimeType: string, properties: Record<string, string>, existing: RemoteFile | undefined,
  ): Promise<RemoteFile> {
    await this.begin("upload");
    let file: RemoteFile;
    if (existing) {
      const current = this.files.get(existing.id)?.file;
      if (!current) throw new RemoteStoreError({ kind: "notFound" });
      file = copy(current);
      file.name = name;
      file.properties = { ...file.properties, ...properties };
    } else {
      file = { id: `file-${this.nextFileNumber}`, name, modifiedAt: new Date(), properties: { ...properties } };
      this.nextFileNumber += 1;
    }
    file.modifiedAt = new Date();
    file.size = data.length;
    this.files.set(file.id, { file, data: data.slice() });
    this.changeLog.push(file.id);
    return copy(file);
  }

  async delete(file: RemoteFile): Promise<void> {
    await this.begin("delete");
    if (!this.files.delete(file.id)) throw new RemoteStoreError({ kind: "notFound" });
    this.changeLog.push(file.id);
  }

  private async begin(operation: Operation): Promise<void> {
    this.performed.push(operation);
    if (this.failure) throw this.failure;
    const action = this.pendingActions.get(operation)?.shift();
    if (action) await action();
  }
}

function copy(file: RemoteFile): RemoteFile {
  return { ...file, modifiedAt: new Date(file.modifiedAt), properties: { ...file.properties } };
}
