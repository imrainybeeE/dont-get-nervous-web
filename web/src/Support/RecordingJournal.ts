/** Device-local crash recovery. This is a separate IndexedDB database, never a synced record.
 * Store bytes rather than Blobs for Safari. Each recorder part has its own container framing. */
export interface RecordingIdentity {
  takeID: string;
  scriptID: string;
  startedAt: Date;
  stretch: number;
}

export interface RecoveredRecordingSegment {
  stretch: number;
  part: number;
  /** True only after MediaRecorder delivered its final data and stop event. */
  finalized: boolean;
  audio: Blob;
}

export interface RecoveredRecording {
  takeID: string;
  scriptID: string;
  startedAt: Date;
  segments: RecoveredRecordingSegment[];
}

/** Optional extension of RecordingTarget, consumed by SpeechIO without changing the shared contract. */
export interface CheckpointRecordingTarget {
  checkpoint(part: number, sequence: number, audio: Blob): Promise<void>;
  finalizePart(part: number, audio: Blob): Promise<void>;
  /** `complete` is false when recording stopped early, so the audio covers only the stretch's start. */
  writeSegments(audio: Blob[], complete: boolean): Promise<void>;
}

interface Row extends RecordingIdentity {
  part: number;
  sequence: number;
  type: string;
  bytes: ArrayBuffer;
}

const storeName = "chunks";

function request<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error("Recording journal request failed."));
  });
}

function committed(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("Recording journal transaction aborted."));
    tx.onerror = () => reject(tx.error ?? new Error("Recording journal write failed."));
  });
}

export class RecordingJournal {
  static readonly databaseName = "dontgetnervous-recording-journal";
  readonly #factory: IDBFactory;

  constructor(factory: IDBFactory) { this.#factory = factory; }

  async #open(): Promise<IDBDatabase> {
    const r = this.#factory.open(RecordingJournal.databaseName, 1);
    r.onupgradeneeded = () => {
      const store = r.result.createObjectStore(storeName, { keyPath: ["takeID", "stretch", "part", "sequence"] });
      store.createIndex("take", "takeID");
      store.createIndex("part", ["takeID", "stretch", "part"]);
    };
    const db = await request(r);
    db.onversionchange = () => db.close();
    return db;
  }

  async #transaction<T>(mode: IDBTransactionMode, body: (store: IDBObjectStore) => Promise<T>): Promise<T> {
    const db = await this.#open();
    try {
      const tx = db.transaction(storeName, mode);
      const done = committed(tx);
      // Attach immediately: a failed request may abort before body rejects.
      void done.catch(() => {});
      try {
        const value = await body(tx.objectStore(storeName));
        await done;
        return value;
      } catch (error) {
        try { tx.abort(); } catch { /* Already completed. */ }
        throw error;
      }
    } finally { db.close(); }
  }

  async checkpoint(identity: RecordingIdentity, part: number, sequence: number, audio: Blob): Promise<void> {
    const row: Row = { ...identity, part, sequence, type: audio.type, bytes: await audio.arrayBuffer() };
    await this.#transaction("readwrite", async store => { await request(store.put(row)); });
  }

  /** Replace the raw chunks atomically with a finalized, independently decodable container. */
  async finalizePart(identity: RecordingIdentity, part: number, audio: Blob): Promise<void> {
    const row: Row = { ...identity, part, sequence: -1, type: audio.type, bytes: await audio.arrayBuffer() };
    await this.#transaction("readwrite", async store => {
      const keys = await request(store.index("part").getAllKeys([identity.takeID, identity.stretch, part]));
      for (const key of keys) await request(store.delete(key));
      await request(store.put(row));
    });
  }

  async recover(): Promise<RecoveredRecording[]> {
    const rows = await this.#transaction("readonly", async store => await request(store.getAll()) as Row[]);
    const groups = new Map<string, Row[]>();
    for (const row of rows) {
      const group = groups.get(row.takeID) ?? [];
      group.push(row);
      groups.set(row.takeID, group);
    }
    return [...groups.values()].flatMap(group => {
      const first = group[0];
      if (!first) return [];
      const parts = new Map<string, Row[]>();
      for (const row of group) {
        const key = `${row.stretch}:${row.part}`;
        const part = parts.get(key) ?? [];
        part.push(row);
        parts.set(key, part);
      }
      const segments = [...parts.values()].flatMap(part => {
        const header = part[0];
        if (!header) return [];
        const final = part.find(row => row.sequence === -1);
        const prefix: ArrayBuffer[] = [];
        // Raw chunks need the initialization bytes and every intervening chunk. Never concatenate across a hole.
        for (const row of part.sort((a, b) => a.sequence - b.sequence)) {
          if (row.sequence !== prefix.length) break;
          prefix.push(row.bytes);
        }
        return [{
          stretch: header.stretch, part: header.part, finalized: !!final,
          audio: new Blob(final ? [final.bytes] : prefix, { type: final?.type ?? header.type }),
        }];
      }).sort((a, b) => a.stretch - b.stretch || a.part - b.part);
      return [{ takeID: first.takeID, scriptID: first.scriptID, startedAt: first.startedAt, segments }];
    }).sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
  }

  /** Only after durable take save or an explicit discard. Never remove recovery data on app startup. */
  async acknowledge(takeID: string): Promise<void> {
    await this.#transaction("readwrite", async store => {
      const keys = await request(store.index("take").getAllKeys(takeID));
      for (const key of keys) await request(store.delete(key));
    });
  }
}
