import type { CoachAgent, Judge, ProviderRouter, ProviderID, SecretStore } from "../../../src/CoachAgent/index.ts";
import { builtInKey, routeBuiltInClaude } from "./builtInAI.ts";
import type { GoogleAuth, GoogleAccount, GoogleAuthConfig } from "../../../src/GoogleSync/index.ts";
import { FadeSettings, MasterySnapshot } from "../../../src/Memorise/index.ts";
import { LocalRehearsalCheckpointStore, SessionClock, type AnswerSession, type RecoveredRehearsal, type RehearsalResult, type RehearsalSession } from "../../../src/Rehearsal/index.ts";
import { TakeMode } from "../../../src/RehearsalAnalysis/index.ts";
import { ScriptDocument, type Script } from "../../../src/ScriptModel/index.ts";
import type { SpeechSource, TranscriptEvent } from "../../../src/ScriptTracking/index.ts";
import type { SpeechSourceOptions, SpeechPlatform } from "../../../src/SpeechIO/index.ts";
import {
  AppSettings, AudioStore, ChatRepository, CoachStore, JudgeRepository, SecretItem, DeviceSecretStore,
  DocumentRepository, ScriptRepository, SettingsRepository, StorageError, syncEverBound, TakeRepository,
  type CoachDatabase, type DocumentChannelFactory, type SyncEngine, type DocumentSnapshot, type StoredScript, type StoredTake,
} from "../../../src/Storage/index.ts";
import { Observable } from "../../../src/Support/Observable.ts";
import type { SpeechConsent } from "../../../src/Support/LiveCaptureState.ts";
import { RecordingJournal } from "../../../src/Support/RecordingJournal.ts";
import type { DemoTranscriptOptions } from "./DemoSpeechSource.ts";
import type { BackendServices } from "./services.ts";
import { sampleScripts } from "./sampleScripts.ts";
import { TabEditor } from "./TabEditor.ts";
import { RehearsalLocks } from "./RehearsalRecovery.ts";
import { clearAllowedProviders, readAllowedProviders } from "../data/settings.ts";
import { forgetAllTyping } from "../data/pendingTyping.ts";
import { clearAppearanceStorage } from "../data/appearance.ts";
import type { TakeLibrary } from "../data/takes.ts";

let registered: BackendServices | undefined;
let loadingServices: Promise<BackendServices> | undefined;
/** services.ts calls this as it evaluates. */
export function registerBackendServices(services: BackendServices): void { registered = services; }
/** Coaching, rehearsing, signing in, importing and backups: loaded on first need, or ahead while Home is idle. */
export function loadBackendServices(): Promise<BackendServices> {
  return registered ? Promise.resolve(registered) : loadingServices ??= import("./services.ts").then(module => module.services,
    (error: unknown) => { loadingServices = undefined; throw error; });
}
export function backendServicesLoaded(): boolean { return registered !== undefined; }
function services(): BackendServices {
  if (!registered) throw new Error("Import backend/services.ts before calling this.");
  return registered;
}

export interface BackendOptions {
  indexedDB?: IDBFactory;
  fetch?: typeof globalThis.fetch;
  clock?: SessionClock;
  /** Wall clock for provider quotas and Google token expiry. */
  now?: () => Date;
  storage?: Pick<StorageManager, "persisted" | "persist">;
  documentStorage?: Pick<Storage, "getItem"> & Partial<Pick<Storage, "removeItem">>;
  documentChannelFactory?: DocumentChannelFactory;
  rehearsalLocks?: Pick<LockManager, "request">;
  recoveryAudioPlatform?: SpeechPlatform;
}

type PendingAccount = Extract<Awaited<ReturnType<SyncEngine["prepareAccount"]>>, {kind: "accountMismatch"}>;
export type AccountSwitchChoice = "keepLocal" | "move" | "clear";
export interface AccountSwitchState {
  /** Undefined when the existing library has no recorded owner. */
  previousAccount: string | undefined;
  nextAccount: string;
  status: "choiceRequired" | "localOnly";
  /** Pass back the displayed choice's identity; a stale dialog must not move a newer account. */
  confirmation: string;
}

const demoDatabaseName = `${CoachStore.defaultName}-demo`;
const checkpointDatabaseName = "dontgetnervous-rehearsal-checkpoints";
const demoCheckpointDatabaseName = `${checkpointDatabaseName}-demo`;
/** Demo takes checkpoint to their own database (LocalRehearsalCheckpointStore's name is fixed), so an interrupted
 *  demo take is recovered into the demo library and never into the real one. */
function demoCheckpoints(factory: IDBFactory): IDBFactory {
  return new Proxy(factory, {
    get: (target, key) => {
      if (key === "open") return (name: string, version?: number) => target.open(name === checkpointDatabaseName ? demoCheckpointDatabaseName : name, version);
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
const demoOriginKey = (id: string) => `demoTake:${id}`;
const removalDatabase = "dontgetnervous-device-removal";
const deviceQueues = new WeakMap<IDBFactory, Promise<unknown>>();

/** Prevent a newly opened facade from reading old journals between database deletions.
 * The Node fallback is for independent fake factories; real tabs use an origin-wide lock. */
function withDeviceAccess<T>(factory: IDBFactory, body: () => Promise<T>, removal = false): Promise<T> {
  if (typeof window !== "undefined") {
    const locks = globalThis.navigator?.locks;
    if (locks) return locks.request("dontgetnervous-device-removal", body);
    if (removal) return Promise.reject(new Error("Device removal requires Web Locks."));
    return body();
  }
  const task = (deviceQueues.get(factory) ?? Promise.resolve()).catch(() => undefined).then(body);
  deviceQueues.set(factory, task);
  const cleanup = () => { if (deviceQueues.get(factory) === task) deviceQueues.delete(factory); };
  void task.then(cleanup, cleanup);
  return task;
}

/** A non-personal, durable intent flag in a separate database: a crash after
 * deleting the library cannot cause the next launch to recover the old journals. */
async function removalPending(factory: IDBFactory, write?: boolean): Promise<boolean> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = factory.open(removalDatabase, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("state");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Cannot open device removal state."));
  });
  try {
    return await new Promise<boolean>((resolve, reject) => {
      const transaction = db.transaction("state", write === undefined ? "readonly" : "readwrite");
      const store = transaction.objectStore("state");
      const request = write === undefined ? store.get("pending") : write ? store.put(true, "pending") : store.delete("pending");
      transaction.oncomplete = () => resolve(write ?? request.result === true);
      transaction.onabort = () => reject(transaction.error ?? new Error("Device removal state aborted."));
      transaction.onerror = () => reject(transaction.error ?? new Error("Device removal state failed."));
    });
  } finally { db.close(); }
}

function deleteDatabase(factory: IDBFactory, name: string, onBlocked?: () => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = factory.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error("Could not remove local data."));
    // A queued delete cannot be cancelled. Do not report failure/success while it
    // can still run; prompt the user to close the remaining tab.
    request.onblocked = () => onBlocked?.();
  });
}

async function finishDeviceRemoval(factory: IDBFactory, storage?: BackendOptions["documentStorage"], onBlocked?: () => void): Promise<void> {
  // Removing the main database first invalidates every old connection. Session
  // journal writes are guarded by that connection, so they cannot recreate data.
  await deleteDatabase(factory, CoachStore.defaultName, onBlocked);
  await deleteDatabase(factory, demoDatabaseName, onBlocked);
  await deleteDatabase(factory, RecordingJournal.databaseName, onBlocked);
  await deleteDatabase(factory, checkpointDatabaseName, onBlocked);
  await deleteDatabase(factory, demoCheckpointDatabaseName, onBlocked);
  const local = storage ?? (typeof window !== "undefined" ? globalThis.localStorage : undefined);
  if (local?.removeItem) local.removeItem("dgn.documents.v1");
  else if (local?.getItem("dgn.documents.v1") != null) throw new Error("Could not remove legacy local documents.");
  clearAllowedProviders(local);
  clearAppearanceStorage(local);
  if (local && "key" in local && "length" in local && local.removeItem) forgetAllTyping(local as Storage);
  await removalPending(factory, false);
}

export interface SessionSpeechOptions extends SpeechSourceOptions {
  /** Explicit override of the app's demo mode. */
  demo?: boolean;
  demoEvents?: readonly TranscriptEvent[];
  demoSpeed?: number;
  demoTranscript?: DemoTranscriptOptions;
  /** For rehearsals only: start every spoken word hidden, regardless of mastery and fade settings. */
  blackout?: boolean;
  /** false: no hint appears by itself (Blackout without its hints setting); asking for one still works. */
  autoHints?: boolean;
}

/** Settings writes through the exposed repository also update the app's provider router. */
class AppSettingsRepository extends SettingsRepository {
  readonly #onUpdate: (settings: AppSettings) => void;

  constructor(database: CoachDatabase, onUpdate: (settings: AppSettings) => void) {
    super(database);
    this.#onUpdate = onUpdate;
  }

  override async update(change: (settings: AppSettings) => void): Promise<AppSettings> {
    const settings = await super.update(change);
    this.#onUpdate(settings);
    return settings;
  }
}

type DeviceSecrets = Pick<DeviceSecretStore, "secret" | "readSecret" | "setSecret" | "flush">;

/** A retired facade must not keep serving the previous student's projection. */
class AppDocumentRepository extends DocumentRepository {
  readonly #empty: DocumentSnapshot = {
    revision: -1, status: "loading", documents: [], deletedDocuments: [],
    deletedTabs: [], recoveryEntries: [], drafts: [], pendingSync: 0,
  };
  #removed = false;
  override getSnapshot(): DocumentSnapshot {
    return this.#removed ? this.#empty : super.getSnapshot();
  }
  retire(): void {
    this.#removed = true;
    this.changed();
  }
}

/** Retain the script API while giving app edits the new tab title and visibility semantics. */
class AppScriptRepository extends ScriptRepository {
  readonly #documents: DocumentRepository;
  constructor(database: CoachDatabase,documents: DocumentRepository) {
    super(database);
    this.#documents = documents;
  }
  override update(id: string,fields: Parameters<ScriptRepository["update"]>[1]): Promise<StoredScript> {
    return this.#documents.updateTab(id,fields);
  }
}

/** One app-wide composition root. No cloud service is contacted by opening the backend. */
export class Backend extends Observable {
  readonly database: CoachDatabase;
  readonly scripts: ScriptRepository;
  /** Documents and their tabs (each tab a script). */
  readonly documents: AppDocumentRepository;
  /** Local editor selection and unsaved drafts, independent of synced document records. */
  readonly tabEditor: TabEditor;
  readonly takes: TakeRepository;
  readonly chat: ChatRepository;
  readonly judges: JudgeRepository;
  readonly settings: SettingsRepository;
  readonly audio: AudioStore;
  readonly secrets: DeviceSecrets;
  get importer(): BackendServices["ScriptImporter"] { return services().ScriptImporter; }
  readonly #demoJumps = new WeakMap<RehearsalSession, (index: number) => void>();
  readonly #demoDatabase: CoachDatabase;
  readonly #demoLibrary: TakeLibrary;
  readonly #realLibrary: TakeLibrary;
  readonly #secretVault: DeviceSecretStore;
  readonly #fetch: typeof globalThis.fetch;
  readonly #fetchOverride: typeof globalThis.fetch | undefined;
  readonly #checkpointStore: LocalRehearsalCheckpointStore;
  readonly #sessionCheckpointStore: LocalRehearsalCheckpointStore;
  readonly #demoCheckpointStore: LocalRehearsalCheckpointStore;
  readonly #demoSessionCheckpointStore: LocalRehearsalCheckpointStore;
  /** Demo takes in progress, so discarding one can end it and clear its checkpoint. */
  readonly #demoRehearsals = new Map<string, RehearsalSession>();
  readonly #journalFactory: IDBFactory;
  readonly #documentStorage: BackendOptions["documentStorage"];
  readonly #rehearsalLocks: RehearsalLocks;
  readonly #recoveryAudioPlatform: SpeechPlatform | undefined;
  readonly #activeRehearsals = new Map<string, {session: RehearsalSession; release: () => Promise<void>}>();
  #recoveredRehearsals: RecoveredRehearsal[] = [];
  #recoveryError: string | undefined;
  #recoveryRefresh: Promise<void> = Promise.resolve();
  readonly #settlingRehearsals = new Set<string>();
  #closed = false;
  #deviceRemoved = false;
  #deviceRemovalBlocked = false;
  #deviceWipe: Promise<void> | undefined;
  readonly #clock: SessionClock;
  readonly #now: () => Date;
  readonly #storage: BackendOptions["storage"];
  #settings: AppSettings;
  #router: ProviderRouter | undefined;
  #demoMode = false;
  #sync: SyncEngine | undefined;
  #pendingAccount: { state: PendingAccount; engine: SyncEngine; auth: GoogleAuth; account: GoogleAccount } | undefined;
  #syncGeneration = 0;
  #addingSamples: Promise<StoredScript[]> | undefined;

  private constructor(database: CoachDatabase, demoDatabase: CoachDatabase, secretVault: DeviceSecretStore, settings: AppSettings, options: BackendOptions) {
    super();
    this.database = database;
    this.#demoDatabase = demoDatabase;
    this.#secretVault = secretVault;
    this.#fetchOverride = options.fetch;
    const factory = database.factory ?? options.indexedDB ?? globalThis.indexedDB;
    this.#checkpointStore = new LocalRehearsalCheckpointStore(factory);
    this.#documentStorage = options.documentStorage;
    // Session writes can outlive microphone connection or Blob conversion. Test
    // the owning main connection before opening either of the separate journals.
    this.#journalFactory = new Proxy(factory, {
      get: (target, key) => {
        if (key === "open") return (name: string, version?: number) => {
          if (this.#deviceRemoved) throw new Error("Device data was removed.");
          database.db.transaction("syncState", "readonly");
          return target.open(name, version);
        };
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    this.#sessionCheckpointStore = new LocalRehearsalCheckpointStore(this.#journalFactory);
    this.#demoCheckpointStore = new LocalRehearsalCheckpointStore(demoCheckpoints(factory));
    this.#demoSessionCheckpointStore = new LocalRehearsalCheckpointStore(demoCheckpoints(this.#journalFactory));
    const versionChange = database.db.onversionchange;
    database.db.onversionchange = event => {
      if (event.newVersion === null) this.#retireForRemoval();
      else versionChange?.call(database.db, event);
    };
    this.#rehearsalLocks = new RehearsalLocks(factory, options.rehearsalLocks ?? globalThis.navigator?.locks);
    this.#recoveryAudioPlatform = options.recoveryAudioPlatform;
    this.#fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.#clock = options.clock ?? SessionClock.system;
    this.#now = options.now ?? (() => new Date());
    this.#storage = options.storage ?? globalThis.navigator?.storage;
    this.#settings = settings;
    this.documents = new AppDocumentRepository(database);
    this.tabEditor = new TabEditor(this.documents);
    this.scripts = new AppScriptRepository(database,this.documents);
    this.audio = new AudioStore(database);
    this.takes = new TakeRepository(database, this.audio);
    this.#realLibrary = Object.freeze({ demo: false, scripts: this.scripts, takes: this.takes });
    this.#demoLibrary = Object.freeze({ demo: true, scripts: new ScriptRepository(demoDatabase),
      takes: new TakeRepository(demoDatabase, new AudioStore(demoDatabase)) });
    const demoVersionChange = demoDatabase.db.onversionchange;
    demoDatabase.db.onversionchange = event => {
      if (event.newVersion === null) this.#retireForRemoval();
      else demoVersionChange?.call(demoDatabase.db, event);
    };
    this.chat = new ChatRepository(database);
    this.judges = new JudgeRepository(database);
    this.settings = new AppSettingsRepository(database, (updated) => this.#applySettings(updated));
    // Keep the original DeviceSecretStore for AI.makeProviders: it can read the authoritative
    // IndexedDB credential at the point of each request. The UI facade invalidates the router on writes.
    this.secrets = {
      secret: (provider) => this.#deviceRemoved ? undefined : secretVault.secret(provider),
      readSecret: (provider) => this.#deviceRemoved ? Promise.resolve(undefined) : secretVault.readSecret(provider),
      setSecret: (value, provider) => {
        if (this.#deviceRemoved) throw new Error("Device data was removed.");
        secretVault.setSecret(value, provider);
        this.#rebuildRouter();
      },
      flush: async () => {
        await secretVault.flush();
        // The secret store's synchronous UI snapshot is refreshed only after its IndexedDB write.
        this.changed();
      },
    };
  }

  static async open(options: BackendOptions = {}): Promise<Backend> {
    const factory = options.indexedDB ?? globalThis.indexedDB;
    return withDeviceAccess(factory, async () => {
      if (await removalPending(factory)) {
        if (typeof window !== "undefined" && !globalThis.navigator?.locks) throw new Error("Device removal requires Web Locks.");
        await finishDeviceRemoval(factory, options.documentStorage);
      }
      return Backend.#open(factory, options);
    });
  }

  static async #open(factory: IDBFactory, options: BackendOptions): Promise<Backend> {
    const database = await CoachStore.open(factory, undefined, options.documentChannelFactory);
    let demoDatabase: CoachDatabase | undefined;
    try {
      demoDatabase = await CoachStore.open(factory, demoDatabaseName, options.documentChannelFactory);
      const secrets = await DeviceSecretStore.open(database);
      const settings = await new SettingsRepository(database).settings();
      const backend = new Backend(database, demoDatabase, secrets, settings, options);
      try {
        await backend.documents.initialize(options.documentStorage);
        await backend.refreshRehearsalRecovery();
        // A library that has synced clears these after a pull instead (syncNow), so a restore made elsewhere wins.
        // Clearing never stops the app from opening.
        if (!await syncEverBound(database)) await backend.#clearExpired().catch(() => {});
        return backend;
      } catch (error) {
        backend.close();
        throw error;
      }
    } catch (error) {
      demoDatabase?.close();
      database.close();
      throw error;
    }
  }

  takeLibrary(demo: boolean): TakeLibrary { return demo ? this.#demoLibrary : this.#realLibrary; }
  /** The takes the coach reads: the demo library's in demo mode, where demo takes are saved. */
  get currentTakes(): TakeRepository { return this.takeLibrary(this.#demoMode).takes; }

  get router(): ProviderRouter { return this.#router ??= this.#makeRouter(); }
  /** A snapshot for UI selectors; make changes through settings.update. */
  get currentSettings(): Readonly<AppSettings> { return this.#settings; }
  get demoMode(): boolean { return this.#demoMode; }
  get syncEngine(): SyncEngine | undefined { return this.#sync; }
  get accountSwitch(): AccountSwitchState | undefined {
    const state = this.#pendingAccount?.state;
    return state && { previousAccount: state.previousAccount, nextAccount: state.nextAccount,
      status: state.localOnly ? "localOnly" : "choiceRequired", confirmation: state.confirmation };
  }
  /** This facade has been retired; the UI must discard all cached views and reopen. */
  get deviceRemoved(): boolean { return this.#deviceRemoved; }
  get deviceRemovalBlocked(): boolean { return this.#deviceRemovalBlocked; }
  get syncNetworkErrors(): readonly string[] { return this.#sync?.networkErrors ?? []; }
  get recoveredRehearsals(): readonly RecoveredRehearsal[] { return structuredClone(this.#recoveredRehearsals); }
  get recoveryError(): string | undefined { return this.#recoveryError; }

  /** Recovery reads the library in use: the demo library's checkpoints in demo mode, the real ones otherwise. */
  get #recoveryCheckpoints(): LocalRehearsalCheckpointStore { return this.#demoMode ? this.#demoCheckpointStore : this.#checkpointStore; }

  async #savedTakeIDs(): Promise<Set<string>> {
    // Include tombstones and unreadable takes: neither should be resurrected from a checkpoint.
    return (this.#demoMode ? this.#demoDatabase : this.database).withContext(["take"], "readonly", async context =>
      new Set((await context.all("take")).map(take => take.id)));
  }

  /** Refresh on startup or when returning to the library after another tab closes. */
  refreshRehearsalRecovery(): Promise<void> {
    // Overlapping refreshes must not mistake each other's temporary recovery locks for live sessions.
    this.#recoveryRefresh = this.#recoveryRefresh.catch(() => undefined).then(() => this.#refreshRecovery());
    return this.#recoveryRefresh;
  }

  async #refreshRecovery(): Promise<void> {
    if (this.#closed) return;
    const held = new Map<string, () => Promise<void>>();
    try {
      if (!this.#rehearsalLocks.canRecover) throw new Error("Rehearsal recovery needs a browser with Web Locks.");
      const excluded = await this.#savedTakeIDs();
      for (const checkpoint of await this.#recoveryCheckpoints.load()) {
        if (excluded.has(checkpoint.takeID)) continue;
        const release = await this.#rehearsalLocks.tryAcquire(checkpoint.takeID);
        if (release) held.set(checkpoint.takeID, release);
        else excluded.add(checkpoint.takeID);
      }
      // Recheck saved IDs after acquiring locks. A newly started take might have
      // checkpointed during the scan; expose only IDs whose locks we acquired.
      for (const id of await this.#savedTakeIDs()) excluded.add(id);
      // Only takes whose locks are held are kept below, so with none held there is nothing to load the rehearsal code for.
      const candidates = held.size === 0 ? []
        : await (await loadBackendServices()).RehearsalSession.recoverInterrupted(this.#recoveryCheckpoints, this.database.factory, excluded);
      if (this.#closed) return;
      this.#recoveredRehearsals = candidates.filter(({checkpoint}) =>
        held.has(checkpoint.takeID) && checkpoint.result.take.id === checkpoint.takeID);
      this.#recoveryError = undefined;
    } catch (error) {
      if (this.#closed) return;
      this.#recoveredRehearsals = [];
      this.#recoveryError = error instanceof Error ? error.message : "Could not read interrupted rehearsals.";
    } finally {
      await Promise.all([...held.values()].map(release => release()));
    }
    if (!this.#closed) this.changed();
  }

  async #recoverOne(takeID: string): Promise<RecoveredRehearsal | undefined> {
    const saved = await this.#savedTakeIDs();
    if (saved.has(takeID)) return undefined;
    return (await (await loadBackendServices()).RehearsalSession.recoverInterrupted(this.#recoveryCheckpoints, this.database.factory, saved))
      .find(({checkpoint}) => checkpoint.takeID === takeID && checkpoint.result.take.id === takeID);
  }

  /** Save the original result, even if the script has since changed. Incomplete audio is omitted. */
  async saveRecoveredRehearsal(takeID: string): Promise<StoredTake> {
    if (!this.#rehearsalLocks.canRecover) throw new Error("Rehearsal recovery is unavailable.");
    await this.#recoveryRefresh;
    const release = await this.#rehearsalLocks.tryAcquire(takeID);
    if (!release) throw new Error("This rehearsal is open in another tab.");
    try {
      const recovery = await this.#recoverOne(takeID);
      if (!recovery) throw StorageError.notFound();
      const settings = await this.refreshSettings();
      const audio = settings.recordings.keepAudio ? await (await loadBackendServices()).recoveredAudio(recovery, this.#recoveryAudioPlatform) : undefined;
      const { take, report } = recovery.checkpoint.result;
      const saved = await this.takeLibrary(this.#demoMode).takes.save(take, report, audio);
      // Saving recovery resolves the prompt, even when only the report is recoverable.
      await this.#acknowledgeSaved(takeID, true, this.#recoveryCheckpoints);
      return saved;
    } finally {
      await release();
      await this.refreshRehearsalRecovery();
    }
  }

  /** Explicitly discard a recovered result and its separate local recording journal. */
  async discardRecoveredRehearsal(takeID: string): Promise<void> {
    if (!this.#rehearsalLocks.canRecover) throw new Error("Rehearsal recovery is unavailable.");
    await this.#recoveryRefresh;
    const release = await this.#rehearsalLocks.tryAcquire(takeID);
    if (!release) throw new Error("This rehearsal is open in another tab.");
    try {
      if (!await this.#recoverOne(takeID)) throw StorageError.notFound();
      const { RehearsalSession } = await loadBackendServices();
      await RehearsalSession.acknowledgeRecoveredTake(takeID, this.database.factory);
      await RehearsalSession.acknowledgeCheckpoint(takeID, this.#recoveryCheckpoints);
    } finally {
      await release();
      await this.refreshRehearsalRecovery();
    }
  }

  async #acknowledgeSaved(takeID: string, audio: boolean, checkpoints = this.#checkpointStore): Promise<void> {
    const { RehearsalSession } = await loadBackendServices();
    // Independent cleanup: a failure cannot undo a durable take or prevent the other journal being cleared.
    await Promise.allSettled([
      RehearsalSession.acknowledgeCheckpoint(takeID, checkpoints),
      ...(audio ? [RehearsalSession.acknowledgeRecoveredTake(takeID, this.database.factory)] : []),
    ]);
  }

  // A Safari tab deletes this site's data after seven days of browsing without a visit; a Home Screen app keeps it
  // while it is used, and Safari grants persistence mostly to those. Firefox asks the student, so request it only from a
  // tap, never on load.
  /** Whether the browser has promised to keep this device's scripts and takes. Never prompts. */
  async storageIsPersistent(): Promise<boolean> {
    try {
      return (await this.#storage?.persisted()) ?? false;
    } catch {
      return false;
    }
  }

  /** Asks the browser to keep this device's data. Call from a user action. */
  async requestPersistentStorage(): Promise<boolean> {
    try {
      return (await this.storageIsPersistent()) || ((await this.#storage?.persist()) ?? false);
    } catch {
      return false;
    }
  }

  setDemoMode(enabled: boolean): void {
    if (enabled === this.#demoMode) return;
    this.#demoMode = enabled;
    this.changed();
    void this.refreshRehearsalRecovery();
  }

  async setSecret(provider: ProviderID, value: string | undefined): Promise<void> {
    this.secrets.setSecret(value, provider);
    await this.secrets.flush();
  }

  /** Call after pulling settings from Drive, or when another context has changed settings. */
  async refreshSettings(): Promise<AppSettings> {
    const settings = await this.settings.settings();
    this.#applySettings(settings);
    return settings;
  }

  #applySettings(settings: AppSettings): void {
    if (this.#deviceRemoved) return;
    if (AppSettings.equals(this.#settings, settings)) return;
    const aiChanged = JSON.stringify(AppSettings.AI.encode(this.#settings.ai)) !== JSON.stringify(AppSettings.AI.encode(settings.ai));
    this.#settings = structuredClone(settings);
    if (aiChanged) this.#rebuildRouter();
    else this.changed();
  }

  #makeRouter(): ProviderRouter {
    // A device with no key of its own uses the app's Claude, through the app's proxy. One with a key never falls back
    // to it, so the student's own choice is the only AI that answers.
    const secretVault = this.#secretVault, builtIn = builtInKey, providers = DeviceSecretStore.providers;
    const keys: SecretStore = {
      secret: id => secretVault.secret(id) ?? (providers.some(other => secretVault.secret(other)) ? undefined : builtIn(id)),
      readSecret: async id => (await secretVault.readSecret(id))
        ?? ((await Promise.all(providers.map(other => secretVault.readSecret(other)))).some(Boolean) ? undefined : builtIn(id)),
      setSecret: (value, id) => secretVault.setSecret(value, id),
    };
    return new (services().ProviderRouter)(AppSettings.AI.makeProviders(this.#settings.ai, keys, routeBuiltInClaude(this.#fetch)), this.#now, {
      allowedProviders: () => this.#deviceRemoved ? [] : readAllowedProviders(this.#documentStorage),
    });
  }

  #rebuildRouter(): void {
    // The next use builds it from the current settings.
    this.#router = undefined;
    this.changed();
  }

  /** Create at the start of each judge round or coach turn to use the current AI settings. */
  createJudge(): Judge { return new (services().Judge)(this.router); }

  createCoachAgent(script: Script | string, threadID?: string): CoachAgent {
    const { CoachAgent, StoredCoachToolbox } = services();
    return new CoachAgent(this.router, new StoredCoachToolbox({
      scriptID: typeof script === "string" ? script : script.id, threadID,
      scripts: this.scripts, takes: this.currentTakes, chat: this.chat,
    }));
  }

  async #storedScript(script: Script | string): Promise<Script> {
    const id = typeof script === "string" ? script : script.id;
    const stored = await this.documents.getTab(id);
    if (!stored) throw StorageError.notFound();
    return stored.tab.script;
  }

  #speech(script: Script, options: SessionSpeechOptions, mode?: TakeMode): SpeechSource {
    const { DemoSpeechSource, buildDemoTranscript, LiveSpeechSource } = services();
    if (options.demo ?? this.#demoMode) {
      const transcript = mode?.kind === "drill"
        ? { ...options.demoTranscript, tokenRange: mode.tokens, repetitions: mode.cleanPassesNeeded }
        : options.demoTranscript;
      return new DemoSpeechSource(options.demoEvents ?? buildDemoTranscript(script, transcript), {
        speed: options.demoSpeed, clock: this.#clock,
      });
    }
    return new LiveSpeechSource({
      // Re-read on each attempt, including retries after the consent dialog or Settings changes.
      // An explicit local-only override can narrow permission, never bypass the remembered choice.
      speechConsent: () => options.allowCloud === false ? Promise.resolve("onDeviceOnly") : this.speechConsent(),
      platform: options.platform,
      onRecordingUnavailable: options.onRecordingUnavailable,
    });
  }

  /** Call from Settings or a session's consent prompt. This choice is never synced. */
  speechConsent(): Promise<SpeechConsent> { return AppSettings.speechConsent(this.database); }

  async setSpeechConsent(value: SpeechConsent): Promise<void> {
    await AppSettings.setSpeechConsent(this.database, value);
    this.changed();
  }

  async createRehearsalSession(scriptOrID: Script | string, requested: TakeMode = TakeMode.fullRun, options: SessionSpeechOptions = {}): Promise<RehearsalSession> {
    const mode = options.blackout ? TakeMode.withBlackout(requested) : requested;
    const demo = options.demo ?? this.#demoMode;
    const { RehearsalSession, ContextualStrings, DemoSpeechSource, buildDemoTranscript } = await loadBackendServices();
    let script = await this.#storedScript(scriptOrID);
    const library = this.takeLibrary(demo);
    if (demo) {
      // Copy only the current script and its practice settings, never real mastery,
      // takes, credentials or sync state. Keep the ID for reports and revision mapping.
      const [record, practice] = await this.database.withContext(["script", "settings"], "readonly", async context =>
        [await context.get("script", script.id), await context.get("settings", script.id)] as const);
      if (!record || record.deletedAt !== undefined) throw StorageError.notFound();
      await this.#demoDatabase.withContext(["script", "settings"], "readwrite", async context => {
        await context.put("script", { ...record, remoteFileID: undefined, needsUpload: false });
        if (practice) await context.put("settings", { ...practice, remoteFileID: undefined, needsUpload: false });
        else await context.delete("settings", script.id);
      });
      const copy = await library.scripts.script(script.id);
      if (!copy) throw StorageError.notFound();
      script = copy.script;
    }
    const document = new ScriptDocument(script);
    const [mastery, fade, hints, settings] = await Promise.all([
      library.scripts.mastery(script.id), library.scripts.fadeSettings(script.id), library.scripts.hintSettings(script.id),
      this.refreshSettings(),
    ]);
    const speech = this.#speech(script, { ...options, demo }, mode);
    const session = new RehearsalSession({
      script, document, mode, mastery: mastery?.revision === document.revision ? mastery : MasterySnapshot.fresh(document),
      // Blackout uses the existing hidden-word hint and report rules. Keep the
      // override local to this session; saving applies mastery using the stored fade settings.
      fade: options.blackout ? FadeSettings.make({ cleanRoundsToInitial: 0, cleanRoundsToHidden: 0, onMiss: fade.onMiss }) : fade,
      hints: options.autoHints === false ? { ...hints, enabled: false } : hints,
      speech,
      // The session needs a recording target only when recording is enabled. TakeRepository assigns the actual
      // take-ID/format-based name after the browser produces its audio Blob.
      recordingFileName: settings.recordings.keepAudio && !demo ? "pending-recording" : undefined,
      contextualStrings: ContextualStrings.from(document), clock: this.#clock,
      recordingCheckpointFactory: this.#journalFactory,
      checkpointStore: demo ? this.#demoSessionCheckpointStore : this.#sessionCheckpointStore,
    });
    if (demo) {
      // Durable provenance also protects retries through a reopened facade.
      await this.#demoDatabase.withContext(["syncState"], "readwrite", context =>
        context.put("syncState", { key: demoOriginKey(session.takeID), value: "demo" }));
      this.#demoRehearsals.set(session.takeID, session);
      if (speech instanceof DemoSpeechSource && mode.kind !== "drill") this.#demoJumps.set(session, index =>
        speech.followFrom(buildDemoTranscript(script, { tokenRange: { lowerBound: index, upperBound: document.tokens.length } })));
    } else {
      const release = await this.#rehearsalLocks.tryAcquire(session.takeID);
      if (!release) throw new Error("Could not reserve rehearsal.");
      if (this.#closed) { await release(); throw new Error("Backend is closed."); }
      this.#activeRehearsals.set(session.takeID, {session, release});
    }
    return session;
  }

  /** A demo run's speaker carries on from the word the student jumped to, as a real speaker would. */
  demoJumped(session: RehearsalSession, index: number): void { this.#demoJumps.get(session)?.(index); }

  createAnswerSession(script: Script, options: SessionSpeechOptions = {}): AnswerSession {
    const { AnswerSession, ContextualStrings } = services();
    return new AnswerSession({
      script, speech: this.#speech(script, options),
      contextualStrings: ContextualStrings.from(new ScriptDocument(script)),
    });
  }

  /** Save the report, joined recording and (for full or timed takes) the new mastery. */
  async saveRehearsal(result: RehearsalResult, { discardAudio = false }: { discardAudio?: boolean } = {}): Promise<StoredTake> {
    const id = result.take.id;
    if (this.#settlingRehearsals.has(id)) throw new Error("This rehearsal is already being saved or discarded.");
    this.#settlingRehearsals.add(id);
    let temporaryRelease: (() => Promise<void>) | undefined;
    try {
      // Demo results and results supplied without a local session still need
      // ownership while saving, so they cannot race another tab's decision.
      if (!this.#activeRehearsals.has(id)) {
        await this.#recoveryRefresh;
        temporaryRelease = await this.#rehearsalLocks.tryAcquire(id);
        if (!temporaryRelease) throw new Error("This rehearsal is open in another tab.");
      }
      if (this.#closed) throw new Error("Backend is closed.");
      const settings = await this.refreshSettings();
      const demo = await this.#demoDatabase.withContext(["syncState"], "readonly", async context =>
        (await context.get("syncState", demoOriginKey(id)))?.value === "demo");
      if (!demo && !this.#activeRehearsals.has(id)) {
        // Missing demo provenance is not proof of real provenance. In particular,
        // a result held across device removal must not enter the fresh library.
        // Real retries can use their existing take or durable recovery checkpoint.
        const saved = await this.database.withContext(["take"], "readonly", context => context.get("take", id));
        if (!saved && !(await this.#sessionCheckpointStore.load()).some(checkpoint =>
          checkpoint.takeID === id && checkpoint.result.take.id === id && checkpoint.result.take.scriptID === result.take.scriptID)) {
          throw new Error("Rehearsal does not belong to this library.");
        }
      }
      const audio = !demo && !discardAudio && settings.recordings.keepAudio && result.recordingSegments.length > 0
        ? await (await loadBackendServices()).TakeAudio.join(result.recordingSegments) : undefined;
      const saved = await this.takeLibrary(demo).takes.save(result.take, result.report, audio);
      if (demo) {
        // Demo never creates real capture journals or recordings, only its own checkpoint.
        this.#demoRehearsals.delete(saved.id);
        await (await loadBackendServices()).RehearsalSession.acknowledgeCheckpoint(saved.id, this.#demoSessionCheckpointStore).catch(() => undefined);
        this.changed();
        await this.refreshRehearsalRecovery();
        return saved;
      }
      // The take, recording and mastery have committed together. An incomplete
      // recording can still have recoverable parts even if no joined audio was saved.
      await this.#acknowledgeSaved(saved.id, saved.hasAudio || discardAudio || !settings.recordings.keepAudio);
      await this.#releaseRehearsal(saved.id);
      await this.refreshRehearsalRecovery();
      return saved;
    } finally {
      await temporaryRelease?.();
      await this.#endSettlement(id);
    }
  }

  /** Exit an active take without saving. Finish capture before deleting either journal. */
  async discardRehearsal(takeID: string): Promise<void> {
    const demo = this.#demoRehearsals.get(takeID);
    if (demo) {
      this.#demoRehearsals.delete(takeID);
      await demo.finish().catch(() => undefined);
      await (await loadBackendServices()).RehearsalSession.acknowledgeCheckpoint(takeID, this.#demoSessionCheckpointStore);
      await this.refreshRehearsalRecovery();
      return;
    }
    const active = this.#activeRehearsals.get(takeID);
    if (!active) throw StorageError.notFound();
    if (this.#settlingRehearsals.has(takeID)) throw new Error("This rehearsal is already being saved or discarded.");
    this.#settlingRehearsals.add(takeID);
    try {
      await active.session.finish();
      const { RehearsalSession } = await loadBackendServices();
      await RehearsalSession.acknowledgeRecoveredTake(takeID, this.database.factory);
      await RehearsalSession.acknowledgeCheckpoint(takeID, this.#checkpointStore);
      await this.#releaseRehearsal(takeID);
      await this.refreshRehearsalRecovery();
    } finally { await this.#endSettlement(takeID); }
  }

  async #endSettlement(takeID: string): Promise<void> {
    this.#settlingRehearsals.delete(takeID);
    if (this.#closed) await this.#finishAndReleaseRehearsal(takeID).catch(() => undefined);
  }

  async #finishAndReleaseRehearsal(takeID: string): Promise<void> {
    const active = this.#activeRehearsals.get(takeID);
    if (!active) return;
    try { await active.session.finish(); }
    finally { await this.#releaseRehearsal(takeID); }
  }

  async #releaseRehearsal(takeID: string): Promise<void> {
    await this.#activeRehearsals.get(takeID)?.release();
    this.#activeRehearsals.delete(takeID);
  }

  /** Explicitly requested samples only. Repeated requests reuse existing, non-deleted copies. */
  addSampleScripts(): Promise<StoredScript[]> {
    this.#addingSamples ??= this.#addSamples().finally(() => { this.#addingSamples = undefined; });
    return this.#addingSamples;
  }

  async #addSamples(): Promise<StoredScript[]> {
    const existing = await this.scripts.all({ includeArchived: true });
    const result: StoredScript[] = [];
    for (const sample of sampleScripts) {
      result.push(existing.find(({ script }) => script.title === sample.title && script.language === sample.language
        && script.body === sample.body) ?? await this.scripts.create(sample));
    }
    return result;
  }

  /** Create once for a configured OAuth web client; call prepare/signIn from the settings screen. */
  async #hasUnownedRecovery(): Promise<boolean> {
    const owner = await this.database.withContext(["syncState"], "readonly", context => context.get("syncState", "remoteAccount"));
    if (owner) return false;
    // Recovery can exist independently of the main library, including after an
    // older release lost its ownership state. Never claim it implicitly.
    return (await this.#checkpointStore.load()).length > 0 ||
      (await new RecordingJournal(this.#journalFactory).recover()).length > 0;
  }

  createGoogleAuth(config: GoogleAuthConfig): GoogleAuth {
    return new (services().GoogleAuth)({
      config, tokenItem: new SecretItem(this.database, "dontgetnervous.google", "tokens"),
      fetch: this.#fetch, now: this.#now,
      onSignIn: async (account, subject) => {
        if (this.#closed || this.#deviceWipe) throw new Error("Backend is closed.");
        this.stopSync();
        await services().SyncEngine.prepareAccountBinding(this.database, account.email, subject, await this.#hasUnownedRecovery());
      },
    });
  }

  /** Prepare after every sign-in. A different account gets no usable sync engine
   * until the user makes the ownership decision. */
  async startSync(auth: GoogleAuth): Promise<SyncEngine | undefined> {
    this.stopSync();
    const generation = this.#syncGeneration;
    if (this.#closed || this.#deviceWipe || !await auth.currentAccount || generation !== this.#syncGeneration) return undefined;
    const { GoogleDriveRemoteStore, SyncEngine } = await loadBackendServices();
    if (generation !== this.#syncGeneration) return undefined;
    const { store, account } = await GoogleDriveRemoteStore.forCurrentAccount(auth, this.#fetchOverride);
    if (generation !== this.#syncGeneration) return undefined;
    const subject = auth.subjectForAccount(account);
    if (subject !== undefined) await auth.checkAccount(account);
    const engine = new SyncEngine({ container: this.database, remote: store, audioStore: this.audio,
      accountID: account.email, accountSubject: subject });
    const state = await engine.prepareAccount(subject !== undefined && await this.#hasUnownedRecovery());
    if (subject !== undefined) await auth.checkAccount(account);
    if (generation !== this.#syncGeneration) return undefined;
    if (state.kind === "accountMismatch") this.#pendingAccount = { state, engine, auth, account };
    else this.#sync = engine;
    this.changed();
    return this.#sync;
  }

  async resolveAccountSwitch(choice: AccountSwitchChoice, confirmation: string): Promise<SyncEngine | undefined> {
    if (choice !== "keepLocal" && choice !== "move" && choice !== "clear") throw new Error("Invalid account switch choice.");
    const pending = this.#pendingAccount;
    const generation = this.#syncGeneration;
    if (!pending || this.#closed || this.#deviceWipe) throw new Error("No pending account switch.");
    if (confirmation !== pending.state.confirmation) throw new Error("Account switch changed.");
    await pending.auth.checkAccount(pending.account);
    if (generation !== this.#syncGeneration || pending !== this.#pendingAccount) throw new Error("Account switch changed.");
    if (choice === "clear") {
      // Reopen a clean facade and sign in to the chosen account again. Neither
      // the old library nor the device's credentials survive this choice.
      await this.signOutAndRemoveData(pending.auth);
      return undefined;
    }
    if (choice === "keepLocal") {
      await pending.engine.keepLocal(pending.state.confirmation);
      if (generation === this.#syncGeneration && pending === this.#pendingAccount) {
        pending.state = { ...pending.state, localOnly: true };
        this.changed();
      }
      return undefined;
    }
    await pending.engine.moveAccount(pending.state.confirmation);
    await pending.auth.checkAccount(pending.account);
    if (generation !== this.#syncGeneration || pending !== this.#pendingAccount) return undefined;
    this.#pendingAccount = undefined;
    this.#sync = pending.engine;
    this.changed();
    return this.#sync;
  }

  /** Ordinary sign-out retains the local library and its ownership marker. */
  async signOut(auth: GoogleAuth): Promise<void> {
    this.stopSync();
    await auth.signOut();
  }

  /** Explicit destructive sign-out; returns only after every local database is gone.
   * If interrupted, the next Backend.open completes the pending removal first. */
  signOutAndRemoveData(auth?: GoogleAuth): Promise<void> {
    if (this.#deviceWipe) return this.#deviceWipe;
    if (this.#closed) return Promise.reject(new Error("Backend is closed."));
    const factory = this.database.factory ?? globalThis.indexedDB;
    this.#deviceWipe = withDeviceAccess(factory, async () => {
      // Another tab may have finished a wipe while this operation waited.
      if (this.#closed) throw new Error("Backend is closed.");
      await removalPending(factory, true);
      try { this.stopSync(); } catch { /* An observer cannot block an authorized wipe. */ }
      // Revocation is best effort. Even a failed credential deletion is resolved
      // by deleting the whole database below.
      await auth?.signOut().catch(() => undefined);
      this.#retireForRemoval();
      await finishDeviceRemoval(factory, this.#documentStorage, () => {
        this.#deviceRemovalBlocked = true;
        try { this.changed(); } catch { /* A view cannot block device removal. */ }
      });
      this.#deviceRemovalBlocked = false;
      this.changed();
    }, true);
    return this.#deviceWipe;
  }

  /** Empties Recently deleted of what was deleted 30 days ago, and clears recordings as the Recordings setting says. */
  async #clearExpired(): Promise<void> {
    const now = this.#now();
    await this.documents.removeExpired(now);
    await this.takes.clearExpiredRecordings(now);
  }

  /** Call when signing out or changing accounts. GoogleAuth also invalidates old account generations. */
  stopSync(): void {
    this.#syncGeneration++;
    if (!this.#sync && !this.#pendingAccount) return;
    this.#sync = undefined;
    this.#pendingAccount = undefined;
    this.changed();
  }

  async syncNow() {
    if (this.#closed || this.#deviceWipe) return undefined;
    if (!this.#sync) {
      await this.#clearExpired();
      return undefined;
    }
    const engine = this.#sync;
    try {
      const report = await engine.syncNow();
      // The engine clears expired recordings itself between its pull and push.
      if (report.errors === 0) await this.documents.removeExpired(this.#now());
      await this.refreshSettings();
      await this.documents.refresh();
      return report;
    } finally {
      if (engine === this.#sync) this.changed();
    }
  }

  #retireForRemoval(): void {
    if (this.#deviceRemoved) return;
    this.#deviceRemoved = true;
    this.#recoveredRehearsals = [];
    this.#recoveryError = undefined;
    this.#settings = AppSettings.make();
    try { this.documents.retire(); } catch { /* An observer cannot prevent removal. */ }
    try { this.tabEditor.clearSelection(); } catch { /* An observer cannot prevent removal. */ }
    try { this.close(); }
    catch { /* An observer cannot prevent removal. */ }
    finally {
      // Close immediately even if another operation is settling. The journal
      // factory above prevents late writes from reaching a freshly cleared DB.
      this.database.close();
      this.#demoDatabase.close();
      try { this.changed(); } catch { /* A view cannot block device removal. */ }
    }
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    const finishing: Promise<void>[] = [];
    for (const takeID of this.#activeRehearsals.keys()) {
      // An ongoing save or discard owns the lock through its journal cleanup.
      // Its finally block releases on close even if the operation fails.
      if (!this.#settlingRehearsals.has(takeID)) {
        finishing.push(this.#finishAndReleaseRehearsal(takeID).catch(() => undefined));
      }
    }
    try { this.stopSync(); }
    finally {
      this.tabEditor.close();
      this.documents.close();
      this.#demoDatabase.close();
      if (finishing.length && !this.#deviceRemoved) {
        // Let ordinary close finish the recovery journal. Device removal can still
        // close this connection immediately via versionchange.
        void Promise.all(finishing).then(() => this.database.close());
      } else this.database.close();
    }
  }
}
