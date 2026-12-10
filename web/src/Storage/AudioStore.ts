// Recordings live in the database's "recordings" store, keyed by file name (`<takeID>.<ext>`), so the names in synced
// take records and the Drive file names (`audio-<file name>`) match. They go in and come out as Blobs, but are stored
// as bytes: WebKit's ephemeral storage (Safari Private Browsing) rejects Blob values in IndexedDB.
import type { UUID } from "../Support/UUID.ts";
import { requestResult, type CoachDatabase, type Context } from "./Schema.ts";

const recordingExtensions = ["caf", "m4a", "mp4", "wav"];

/** A recording as the "recordings" store holds it. */
export interface StoredRecording {
  type: string;
  bytes: ArrayBuffer;
}

/** Take recordings on this device, one per take. */
export class AudioStore {
  readonly database: CoachDatabase;

  constructor(database: CoachDatabase) {
    this.database = database;
  }

  /** Only a plain file name; anything path-like becomes "invalid-name", so it never names
   *  another entry. */
  static safeName(fileName: string): string {
    return fileName === "" || fileName.startsWith(".") || fileName.includes("/") ? "invalid-name" : fileName;
  }

  /** A synced take may only name its own recording: `<takeID>.<audio extension>`. */
  static isValidRecordingName(name: string | undefined, takeID: UUID): boolean {
    if (name === undefined) return true;
    const ext = pathExtension(name).toLowerCase();
    return name === `${takeID.toLowerCase()}.${ext}` && recordingExtensions.includes(ext);
  }

  static mimeType(fileName: string): string {
    switch (pathExtension(fileName).toLowerCase()) {
      case "caf": return "audio/x-caf";
      case "m4a": case "mp4": return "audio/mp4";
      case "wav": return "audio/wav";
      default: return "application/octet-stream";
    }
  }

  /** The file extension for a recording of this MIME type. */
  static fileExtension(mimeType: string): string {
    const essence = mimeType.split(";")[0]!.trim().toLowerCase();
    switch (essence) {
      case "": return "caf";
      case "audio/x-caf": return "caf";
      case "audio/mp4": case "audio/x-m4a": case "audio/aac": return "m4a";
      case "audio/wav": case "audio/x-wav": case "audio/wave": return "wav";
      default: return essence.slice(essence.indexOf("/") + 1).replace(/^x-/, "") || "caf";
    }
  }

  async fileExists(fileName: string): Promise<boolean> {
    return (await this.read(fileName)) !== undefined;
  }

  /** The recording, or undefined if it is not on this device. */
  async read(fileName: string): Promise<Blob | undefined> {
    return AudioStore.blob(await this.transaction("readonly", (store) => AudioStore.get(store, fileName)));
  }

  /** The stored value for `fileName`; use inside a transaction that already includes "recordings". */
  static get(store: IDBObjectStore, fileName: string): Promise<StoredRecording | undefined> {
    return requestResult<StoredRecording | undefined>(store.get(AudioStore.safeName(fileName)));
  }

  static blob(recording: StoredRecording | undefined): Blob | undefined {
    return recording && new Blob([recording.bytes], { type: recording.type });
  }

  /** Reads a Blob's bytes. Call it before opening the transaction that stores them: awaiting anything but an
   *  IndexedDB request inside a transaction lets it commit. */
  static async stored(audio: Blob): Promise<StoredRecording> {
    return { type: audio.type, bytes: await audio.arrayBuffer() };
  }

  /** Uses the same recording-name validation as a pulled take, before storing any bytes. */
  static recordingName(audio: Blob, takeID: UUID): string {
    const fileName = `${takeID.toLowerCase()}.${AudioStore.fileExtension(audio.type)}`;
    if (!AudioStore.isValidRecordingName(fileName, takeID)) {
      throw new Error("Unsupported recording extension.");
    }
    return fileName;
  }

  /** Stores a finished recording. */
  async importRecording(audio: Blob, takeID: UUID): Promise<string> {
    const fileName = AudioStore.recordingName(audio, takeID);
    const recording = await AudioStore.stored(audio);
    await this.transaction("readwrite", (store) => requestResult(store.put(recording, fileName)));
    return fileName;
  }

  /** Stores a recording whose bytes were read beforehand, in the caller's transaction. */
  static put(context: Context, fileName: string, recording: StoredRecording): Promise<IDBValidKey> {
    return requestResult(context.transaction.objectStore("recordings").put(recording, AudioStore.safeName(fileName)));
  }

  /** Never throws: a recording that can't be removed stays. */
  async remove(fileName: string): Promise<void> {
    try {
      await this.transaction("readwrite", (store) => requestResult(store.delete(AudioStore.safeName(fileName))));
    } catch {
      // Ignored.
    }
  }

  async write(data: Uint8Array, fileName: string): Promise<Blob> {
    const recording: StoredRecording = { type: AudioStore.mimeType(fileName), bytes: data.slice().buffer };
    await this.transaction("readwrite", (store) => requestResult(store.put(recording, AudioStore.safeName(fileName))));
    return AudioStore.blob(recording) as Blob;
  }

  private transaction<T>(mode: IDBTransactionMode, body: (store: IDBObjectStore) => Promise<T>): Promise<T> {
    return this.database.withContext(["recordings"], mode, (context) => body(context.transaction.objectStore("recordings")));
  }
}

/** The extension of the last path component. */
function pathExtension(name: string): string {
  const last = name.slice(name.lastIndexOf("/") + 1);
  const dot = last.lastIndexOf(".");
  return dot > 0 ? last.slice(dot + 1) : "";
}
