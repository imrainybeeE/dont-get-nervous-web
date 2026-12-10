import { IDBFactory } from "fake-indexeddb";
import { ReportBuilder, TakeDetail, type TakeReport } from "../../src/RehearsalAnalysis/index.ts";
import { ScriptDocument, type Script } from "../../src/ScriptModel/index.ts";
import { TokenStatus } from "../../src/ScriptTracking/index.ts";
import { AppSettings, SettingsRepository } from "../../src/Storage/AppSettings.ts";
import { AudioStore } from "../../src/Storage/AudioStore.ts";
import { ChatRepository } from "../../src/Storage/ChatRepository.ts";
import { InMemoryRemoteStore } from "../../src/Storage/InMemoryRemoteStore.ts";
import { JudgeRepository } from "../../src/Storage/JudgeRepository.ts";
import { CoachStore, type CoachDatabase } from "../../src/Storage/Schema.ts";
import { ScriptRepository } from "../../src/Storage/ScriptRepository.ts";
import { SyncEngine } from "../../src/Storage/SyncEngine.ts";
import { TakeRepository } from "../../src/Storage/TakeRepository.ts";
import type { RemoteStore } from "../../src/Storage/Types.ts";
import type { UUID } from "../../src/Support/UUID.ts";

/** One simulated device: its own IndexedDB (a separate fake factory) holding records and recordings. */
export class Device {
  readonly container: CoachDatabase;
  readonly audio: AudioStore;
  readonly scripts: ScriptRepository;
  readonly takes: TakeRepository;
  readonly chat: ChatRepository;
  readonly settings: SettingsRepository;
  readonly judge: JudgeRepository;
  readonly sync: SyncEngine;

  private constructor(container: CoachDatabase, remote: RemoteStore) {
    this.container = container;
    this.audio = new AudioStore(container);
    this.scripts = new ScriptRepository(container);
    this.takes = new TakeRepository(container, this.audio);
    this.chat = new ChatRepository(container);
    this.settings = new SettingsRepository(container);
    this.judge = new JudgeRepository(container);
    this.sync = new SyncEngine({ container, remote, audioStore: this.audio, accountID: "student@example.com" });
  }

  /** Test devices have opted in to syncing recordings, unless `uploadRecordings: false`; the app's default is off. */
  static async make(remote: RemoteStore = new InMemoryRemoteStore(), options: { uploadRecordings?: boolean } = {}): Promise<Device> {
    const container = await CoachStore.open(new IDBFactory());
    if (options.uploadRecordings ?? true) await AppSettings.setUploadRecordings(container, true);
    return new Device(container, remote);
  }

  /** Sync bookkeeping the repositories don't expose. */
  async scriptRecord(id: UUID): Promise<{ updatedAt: Date; needsUpload: boolean; remoteFileID: string | undefined }> {
    const record = await this.container.withContext(["script"], "readonly", (context) => context.get("script", id));
    if (!record) throw new Error("no script record");
    return { updatedAt: record.updatedAt, needsUpload: record.needsUpload, remoteFileID: record.remoteFileID };
  }

  async settingsRecord(scriptID: UUID): Promise<{ updatedAt: Date; needsUpload: boolean } | undefined> {
    const record = await this.container.withContext(["settings"], "readonly", (context) => context.get("settings", scriptID));
    return record && { updatedAt: record.updatedAt, needsUpload: record.needsUpload };
  }

  async setTakeDeletedAt(date: Date, id: UUID): Promise<void> {
    await this.container.withContext(["take"], "readwrite", async (context) => {
      const record = await context.get("take", id);
      if (!record) throw new Error("no take record");
      record.deletedAt = date;
      await context.put("take", record);
    });
  }

  async setScriptUpdatedAt(date: Date, id: UUID): Promise<void> {
    await this.container.withContext(["script"], "readwrite", async (context) => {
      const record = await context.get("script", id);
      if (!record) throw new Error("no script record");
      record.updatedAt = date;
      await context.put("script", record);
    });
  }

  async setScriptNeedsUpload(needsUpload: boolean, id: UUID): Promise<void> {
    await this.container.withContext(["script"], "readwrite", async (context) => {
      const record = await context.get("script", id);
      if (!record) throw new Error("no script record");
      record.needsUpload = needsUpload;
      await context.put("script", record);
    });
  }
}

export const Sample = {
  body: `# Opening
Good morning, judges and friends. Every day, our school throws away two hundred plastic bottles.

# The idea
We built a refill station that tracks every bottle saved.`,

  /** A full run where the tokens in `missed` were skipped and everything else was said cleanly from memory. */
  take(script: Script, startedAt: Date, missed: ReadonlySet<number> = new Set()): { detail: TakeDetail; report: TakeReport } {
    const document = new ScriptDocument(script);
    const count = document.tokens.length;
    const indices = [...Array(count).keys()];
    const detail = TakeDetail.make({
      scriptID: script.id, revision: document.revision, mode: { kind: "fullRun" }, startedAt, duration: count * 0.5,
      statuses: indices.map((i) => missed.has(i) ? TokenStatus.skipped : TokenStatus.correct),
      visibility: indices.map(() => "hidden"),
      outcomes: indices.map((i) => missed.has(i) ? "missed" : "clean"),
      tokenTimes: indices.map((i) => i * 0.5),
      heardWords: [], extraWords: [], events: [], hints: [],
    });
    return { detail, report: ReportBuilder.report(detail, document) };
  },

  /** A recording arrives as a Blob. */
  audioFile(bytes = "caff-fake-audio"): Blob {
    return new Blob([bytes], { type: "audio/mp4" });
  },
};

export async function blobText(blob: Blob | undefined): Promise<string | undefined> {
  return blob && new TextDecoder().decode(await blob.arrayBuffer());
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export const text = (data: Uint8Array | undefined): string | undefined => data && new TextDecoder().decode(data);
