import type { RehearsalResult } from "./LiveState.ts";
import type { RecoveredRecording } from "../Support/RecordingJournal.ts";

/** Device-local only. A checkpoint is a saveable result at the last observed take time,
 * not a serialization of the live tracker or an invitation to grade provisional speech. */
export interface RehearsalCheckpoint {
  version: 1;
  takeID: string;
  phase: "interrupted" | "finished";
  cursor: number;
  result: Omit<RehearsalResult, "recordingSegments">;
  recordingFileName: string | undefined;
  recordingStretches: number;
  /** Only known when normal finish successfully collected every recording part. */
  finishedRecordingParts: number | undefined;
}

export interface RehearsalCheckpointStore {
  save(checkpoint: RehearsalCheckpoint): Promise<void>;
  load(): Promise<RehearsalCheckpoint[]>;
  remove(takeID: string): Promise<void>;
}

export interface RecoveredRehearsal {
  checkpoint: RehearsalCheckpoint;
  /** Audio is separate: a raw prefix may be undecodable or shorter than the take.
   * Never attach it to the result timeline without checking completeness. */
  recording: RecoveredRecording | undefined;
}

/** A separate database avoids changing the synced data schema or the audio journal's schema. */
export class LocalRehearsalCheckpointStore implements RehearsalCheckpointStore {
  readonly #factory: IDBFactory;

  constructor(factory: IDBFactory) { this.#factory = factory; }

  async #transaction<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = this.#factory.open("dontgetnervous-rehearsal-checkpoints", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("takes", { keyPath: "takeID" });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise<T>((resolve, reject) => {
        const transaction = db.transaction("takes", mode);
        const request = operation(transaction.objectStore("takes"));
        transaction.oncomplete = () => resolve(request.result);
        transaction.onabort = () => reject(transaction.error ?? request.error ?? new Error("Rehearsal checkpoint aborted."));
        transaction.onerror = () => reject(transaction.error ?? request.error ?? new Error("Rehearsal checkpoint failed."));
      });
    } finally { db.close(); }
  }

  async save(checkpoint: RehearsalCheckpoint): Promise<void> {
    await this.#transaction("readwrite", store => store.put(checkpoint));
  }

  async load(): Promise<RehearsalCheckpoint[]> {
    return this.#transaction("readonly", store => store.getAll());
  }

  async remove(takeID: string): Promise<void> {
    await this.#transaction("readwrite", store => store.delete(takeID));
  }
}
