// The on-device database, in IndexedDB.
import { sha256 } from "@noble/hashes/sha2.js";
import type { UUID } from "../Support/UUID.ts";
import type { DocumentPayload, DocumentOpPayload } from "./DocumentRecords.ts";
import type { NewTab } from "./DocumentRepository.ts";

/** Child records point at their parent by UUID. `deletedAt` is a soft delete (a tombstone that syncs); `needsUpload`
 *  and `remoteFileID` belong to sync. */
export interface SyncedRecord {
  id: UUID;
  updatedAt: Date;
  deletedAt?: Date | undefined;
  needsUpload: boolean;
  remoteFileID?: string | undefined;
}

export interface ScriptRecord extends SyncedRecord {
  title: string;
  body: string;
  languageRaw: string;
  localeIdentifier: string;
  strictnessRaw: string;
  createdAt: Date;
  /** The wire seconds, when finer than the local Date. */
  createdAtReferenceSeconds?: number | undefined;
  /** Local only: each device keeps its own list order. */
  sortOrder: number;
}

export interface TakeRecord extends SyncedRecord {
  scriptID: UUID;
  revisionRaw: string;
  startedAt: Date;
  /** The wire seconds, when finer than the local Date. */
  startedAtReferenceSeconds?: number | undefined;
  duration: number;
  /** `TakeMode` JSON. */
  modeData: Uint8Array;
  /** `TakeDetail` JSON. */
  detailData: Uint8Array;
  /** `TakeReport` JSON. */
  reportData: Uint8Array;
  audioFileName?: string | undefined;
  /** Local only: the Drive file holding this take's audio, once uploaded or found. */
  audioRemoteFileID?: string | undefined;
  fromMemory: number;
  accuracy: number;
  /** Device-local quarantine. Preserve the original bytes and recording; never upload this flag. */
  quarantined?: true;
}

export interface ChatThreadRecord extends SyncedRecord {
  scriptID: UUID;
  title: string;
  createdAt: Date;
  /** The wire seconds, when finer than the local Date. */
  createdAtReferenceSeconds?: number | undefined;
}

/** Written once; never edited. */
export interface ChatMessageRecord extends SyncedRecord {
  threadID: UUID;
  createdAt: Date;
  /** The wire seconds, when finer than the local Date. */
  createdAtReferenceSeconds?: number | undefined;
  /** `ChatMessage` JSON. */
  messageData: Uint8Array;
}

export interface ProposalRecord extends SyncedRecord {
  scriptID: UUID;
  threadID?: UUID | undefined;
  /** `ScriptEditProposal` JSON. Its status is kept equal to `statusRaw`. */
  proposalData: Uint8Array;
  statusRaw: string;
}

/** Local bookkeeping for sync (the Drive changes token). Never synced. */
export interface SyncStateRecord {
  key: string;
  value: string;
}

/** One app-wide setting, such as "recordings.keepAudio", so each syncs on its own: two devices changing different
 *  settings both keep their change. Only settings someone changed are stored; the rest read as defaults. */
export interface SettingRecord extends SyncedRecord {
  /** "<group>.<field>" in `AppSettings`. */
  key: string;
  /** The value as JSON. */
  valueData: Uint8Array;
}

export const SettingRecord = {
  /** The same on every device, so the same setting always meets itself in sync. */
  id(key: string): UUID {
    const bytes = sha256(new TextEncoder().encode(`setting:${key}`)).slice(0, 16);
    bytes[6] = (bytes[6]! & 0x0f) | 0x50;
    bytes[8] = (bytes[8]! & 0x3f) | 0x80;
    const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("").toUpperCase();
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  },
};

export interface JudgeSessionRecord extends SyncedRecord {
  scriptID: UUID;
  startedAt: Date;
  /** The wire seconds, when finer than the local Date. */
  startedAtReferenceSeconds?: number | undefined;
  /** `JudgeSession` JSON. */
  sessionData: Uint8Array;
}

/** One per script, with the script's ID: how it is practised, and whether it is archived. Changing these writes
 *  only this record, so it can't undo an edit to the script made on another device. */
export interface ScriptSettingsRecord extends SyncedRecord {
  /** `FadeSettings` JSON. */
  fadeSettingsData?: Uint8Array | undefined;
  /** `HintSettings` JSON. */
  hintSettingsData?: Uint8Array | undefined;
  targetDuration?: number | undefined;
  archivedAt?: Date | undefined;
  /** The wire seconds, when finer than the local Date. */
  archivedAtReferenceSeconds?: number | undefined;
}

/** One per script, with the script's ID. Rehearsing writes only this record, so it can't undo an edit to the script. */
export interface MasteryRecord extends SyncedRecord {
  /** `StoredMastery` JSON. */
  masteryData: Uint8Array;
}

/** The record stores, named by `RecordKind` raw value, plus sync state. */
export interface StoreRecords {
  proposal: ProposalRecord;
  script: ScriptRecord;
  settings: ScriptSettingsRecord;
  take: TakeRecord;
  thread: ChatThreadRecord;
  message: ChatMessageRecord;
  mastery: MasteryRecord;
  setting: SettingRecord;
  judge: JudgeSessionRecord;
  syncState: SyncStateRecord;
  document: SyncedRecord & { payload: DocumentPayload };
  documentop: SyncedRecord & { payload: DocumentOpPayload; conflicting?: string[] };
  documentState: { key: string; value: number };
  documentMigration: { key: string; raw: string; entries: unknown[]; aliases?: Record<string, UUID | null> };
  /** Device-only, not a RecordKind or outbox row. The version guards explicit save/discard. */
  documentDraft: { id: UUID; version: UUID; fields: NewTab };
}

export type RecordStore = keyof StoreRecords;
/** Recordings: Blobs keyed by the AudioStore file name. Secrets: device-only, keyed by [service, account]. */
export type StoreName = RecordStore | "recordings" | "secrets";

/** Version 1 holds the base records; v2 adds document metadata; v3 adds device-local editor drafts.
 * v4 adds an optional local take quarantine flag, populated lazily without rewriting existing records. */
const schemaVersion = 4;

/** Index names are the field they index. */
const indexes: Record<Exclude<RecordStore, "syncState" | "documentState" | "documentMigration" | "documentDraft" | "document" | "documentop">, string[]> = {
  proposal: ["scriptID"],
  script: [],
  settings: [],
  take: ["scriptID", "audioRemoteFileID"],
  thread: ["scriptID"],
  message: ["threadID"],
  mastery: [],
  setting: [],
  judge: ["scriptID"],
};

function upgrade(db: IDBDatabase, oldVersion: number): void {
  if (oldVersion < 1) {
    for (const [store, fields] of Object.entries(indexes)) {
      const objectStore = db.createObjectStore(store, { keyPath: "id" });
      for (const field of [...fields, "remoteFileID"]) objectStore.createIndex(field, field);
    }
    db.createObjectStore("syncState", { keyPath: "key" });
    db.createObjectStore("recordings");
    db.createObjectStore("secrets");
  }
  if (oldVersion < 2) {
    for (const name of ["document", "documentop"]) {
      db.createObjectStore(name, { keyPath: "id" }).createIndex("remoteFileID", "remoteFileID");
    }
    db.createObjectStore("documentState", { keyPath: "key" });
    db.createObjectStore("documentMigration", { keyPath: "key" });
  }
  if (oldVersion < 3) db.createObjectStore("documentDraft", {keyPath:"id"});
}

/** One request as a promise. Awaiting it inside a transaction keeps the transaction alive. */
export function requestResult<T>(request: IDBRequest): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result as T);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

/** The stores of one transaction. Records read here are copies: a change is saved only by `put`. */
export class Context {
  readonly transaction: IDBTransaction;
  projectionChanged = false;

  constructor(transaction: IDBTransaction) {
    this.transaction = transaction;
  }

  get<S extends RecordStore>(store: S, key: string): Promise<StoreRecords[S] | undefined> {
    return requestResult(this.transaction.objectStore(store).get(key));
  }

  all<S extends RecordStore>(store: S): Promise<StoreRecords[S][]> {
    return requestResult(this.transaction.objectStore(store).getAll());
  }

  /** Records whose indexed field equals `value`. */
  allWhere<S extends RecordStore>(store: S, index: string, value: string): Promise<StoreRecords[S][]> {
    return requestResult(this.transaction.objectStore(store).index(index).getAll(value));
  }

  async put<S extends RecordStore>(store: S, record: StoreRecords[S]): Promise<void> {
    await requestResult(this.transaction.objectStore(store).put(record));
    if (projectionStores.has(store)) this.projectionChanged = true;
  }

  async delete(store: RecordStore, key: string): Promise<void> {
    await requestResult(this.transaction.objectStore(store).delete(key));
    if (projectionStores.has(store)) this.projectionChanged = true;
  }
}

const projectionStores = new Set<StoreName>(["script", "settings", "document", "documentop", "documentMigration", "documentDraft"]);
const databaseListeners = new WeakMap<IDBFactory, Map<string, Set<() => void>>>();
type DocumentChannel = Pick<BroadcastChannel, "postMessage" | "close" | "onmessage">;
export type DocumentChannelFactory = (name: string) => DocumentChannel;

/** The app's database. */
export class CoachDatabase {
  readonly db: IDBDatabase;

  /** Identifies connections opened through the same factory, including isolated test databases. */
  readonly factory?: IDBFactory | undefined;
  readonly #channel?: DocumentChannel;
  readonly #ownListeners = new Set<() => void>();

  constructor(db: IDBDatabase, factory?: IDBFactory, channelFactory?: DocumentChannelFactory) {
    this.db = db;
    this.factory = factory;
    try {
      const openChannel = channelFactory ?? (typeof window !== "undefined" &&
        factory === globalThis.indexedDB && typeof BroadcastChannel !== "undefined"
        ? (name: string) => new BroadcastChannel(name) : undefined);
      this.#channel = openChannel?.("dgn.documents:" + db.name);
      if (this.#channel) this.#channel.onmessage = event => {
        if (typeof event.data === "number") this.notifyDocuments();
      };
    } catch {
      // The repository falls back to checking the durable revision on focus/while visible.
    }
  }

  get hasDocumentChannel(): boolean { return this.#channel !== undefined; }

  subscribeDocuments(listener: () => void): () => void {
    const listeners = this.documentListeners();
    listeners.add(listener);
    this.#ownListeners.add(listener);
    return () => { listeners.delete(listener); this.#ownListeners.delete(listener); };
  }

  private documentListeners(): Set<() => void> {
    const factory = this.factory;
    if (!factory) return this.#ownListeners;
    let names = databaseListeners.get(factory);
    if (!names) databaseListeners.set(factory, names = new Map());
    let listeners = names.get(this.db.name);
    if (!listeners) names.set(this.db.name, listeners = new Set());
    return listeners;
  }

  private notifyDocuments(): void {
    for (const listener of [...this.documentListeners()]) {
      // A view failure cannot change the result of an already committed save.
      try { listener(); } catch (error) { globalThis.reportError?.(error); }
    }
  }

  /** Runs `body` in one transaction over `stores`, then commits. If `body` throws,
   *  the transaction is aborted and nothing it wrote is kept. `body` must await only this context's requests; awaiting
   *  anything else (network, Blob reads, timers) lets IndexedDB commit the transaction early. */
  async withContext<T>(stores: StoreName[], mode: IDBTransactionMode, body: (context: Context) => Promise<T>): Promise<T> {
    const tracksProjection = mode === "readwrite" && stores.some(store => projectionStores.has(store));
    const transaction = this.db.transaction(tracksProjection ? [...new Set([...stores, "documentState" as const])] : stores, mode);
    const finished = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB transaction aborted"));
      transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB transaction failed"));
    });
    let result: T;
    let revision: number | undefined;
    const context = new Context(transaction);
    try {
      result = await body(context);
      if (tracksProjection && context.projectionChanged) {
        revision = ((await context.get("documentState", "revision"))?.value ?? 0) + 1;
        await context.put("documentState", { key: "revision", value: revision });
      }
    } catch (error) {
      finished.catch(() => {});
      try {
        transaction.abort();
      } catch {
        // Already finished or aborted.
      }
      throw error;
    }
    await finished;
    if (revision !== undefined) {
      this.notifyDocuments();
      try { this.#channel?.postMessage(revision); } catch { /* Focus/polling can recover a missed message. */ }
    }
    return result;
  }

  close(): void {
    const listeners = this.documentListeners();
    for (const listener of this.#ownListeners) listeners.delete(listener);
    this.#ownListeners.clear();
    this.#channel?.close();
    this.db.close();
  }
}

const defaultName = "dontgetnervous";

export const CoachStore = {
  defaultName,

  /** Opens (creating or upgrading) the app's database. `indexedDB` is the browser's factory, or a fake in tests; a
   *  separate factory or name keeps simulated devices apart. */
  open(indexedDB: IDBFactory, name: string = defaultName, channelFactory?: DocumentChannelFactory): Promise<CoachDatabase> {
    return new Promise((resolve, reject) => {
      let blocked = false;
      const request = indexedDB.open(name, schemaVersion);
      request.onupgradeneeded = (event) => upgrade(request.result, event.oldVersion);
      request.onsuccess = () => {
        if (blocked) { request.result.close(); return; }
        // Another tab opening a newer version waits until this one lets go.
        const database = new CoachDatabase(request.result, indexedDB, channelFactory);
        request.result.onversionchange = () => database.close();
        resolve(database);
      };
      request.onerror = () => reject(request.error ?? new Error("Could not open the database"));
      request.onblocked = () => {
        blocked = true;
        reject(new Error("Reload the other open tabs to upgrade the library."));
      };
    });
  },
};
