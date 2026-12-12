import { useEffect, useSyncExternalStore } from "react";
import { GoogleAuthError, GoogleTimeoutError, type GoogleAuth, type GoogleAuthConfig } from "../../../src/GoogleSync/index.ts";
import {
  AppSettings, Persistence, RemoteStoreError,
  type BackupImportResult, type PersistenceStatus, type SyncReport,
} from "../../../src/Storage/index.ts";
import { backendServicesLoaded, loadBackendServices, type Backend, type AccountSwitchChoice, type AccountSwitchState } from "../backend/Backend.ts";
import { useBackend } from "../backend/BackendContext.tsx";

export type { AccountSwitchChoice, AccountSwitchState, GoogleAuthConfig, PersistenceStatus, SyncReport, BackupImportResult };
export type SpeechConsent = Awaited<ReturnType<Backend["speechConsent"]>>;

export interface AccountError {
  readonly reason: "notSignedIn" | "unauthorized" | "quotaExceeded" | "notFound" | "network" | "server"
    | "cancelled" | "denied" | "popupBlocked" | "accountLookupFailed" | "accountSwitchChanged" | "partial" | "unknown";
  readonly message: string;
}
const timeoutMessage = new GoogleTimeoutError().reason;
function syncError(error: unknown): AccountError {
  if (error instanceof RemoteStoreError) {
    switch (error.reason.kind) {
      case "network": return {reason: "network", message:
        timeoutMessage.kind === "network" && error.reason.message === timeoutMessage.message
          ? timeoutMessage.message : "Could not reach Google Drive. Try again when connected."};
      case "notSignedIn":
      case "unauthorized": return {reason: error.reason.kind, message: "Reconnect Google Drive to sync."};
      case "quotaExceeded": return {reason: "quotaExceeded", message: "Google Drive has no space for this sync."};
      case "notFound": return {reason: "notFound", message: "A file could not be found on Google Drive."};
      case "server": return {reason: "server", message: "Google Drive could not complete the request."};
    }
  }
  if (error instanceof GoogleAuthError) {
    switch (error.reason.kind) {
      case "cancelled": return {reason: "cancelled", message: "Google sign-in was cancelled."};
      case "denied": return {reason: "denied", message: "Google Drive permission was not granted."};
      case "popupBlocked": return {reason: "popupBlocked", message: "Allow the Google sign-in popup and try again."};
      case "accountLookupFailed": return {reason: "accountLookupFailed", message: "Google could not verify your account."};
    }
  }
  if (error instanceof Error && (error.message === "Account switch changed." || error.message === "No pending account switch.")) {
    return {reason: "accountSwitchChanged", message: "The account choice changed. Review the current choice again."};
  }
  return {reason: "unknown", message: "The account operation could not be completed. Try again."};
}

export type SyncStatus =
  | { readonly kind: "idle" }
  | { readonly kind: "syncing" }
  | { readonly kind: "complete"; readonly report: Readonly<SyncReport> }
  | { readonly kind: "error"; readonly report?: Readonly<SyncReport> };

export interface AccountSnapshot {
  readonly email: string | undefined;
  readonly operation: "restoring" | "signingIn" | "startingSync" | "switching" | "signingOut" | "removing" | undefined;
  readonly syncEnabled: boolean;
  readonly accountSwitch: Readonly<AccountSwitchState> | undefined;
  readonly deviceRemoved: boolean;
  readonly deviceRemovalBlocked: boolean;
  readonly sync: SyncStatus;
  readonly lastError: AccountError | undefined;
  readonly uploadRecordings: boolean | undefined;
  readonly speechConsent: SpeechConsent | undefined;
  readonly persistence: Readonly<PersistenceStatus> | undefined;
}

const idle: SyncStatus = Object.freeze({kind: "idle"});

/** The OAuth web client for Drive sync. Without one, this copy of the app can't sign in, so it never offers to. */
export const googleClientID: string | undefined = import.meta.env.VITE_GOOGLE_CLIENT_ID || undefined;
/** The account circle's letter: the signed-in account's first letter, or undefined when signed out. */
export function accountInitial(email: string | undefined): string | undefined {
  const first = email?.trim()[0];
  return first ? first.toLocaleUpperCase() : undefined;
}

/** One controller per mounted backend; no OAuth object, engine or raw provider errors escape to a view. */
export class AccountData {
  readonly #backend: Backend;
  readonly #persistence: Persistence;
  #auth: GoogleAuth | undefined;
  #clientID: string | undefined;
  #restore: Promise<void> | undefined;
  #generation = 0;
  #settingsGeneration = 0;
  #engine: Backend["syncEngine"];
  #listeners = new Set<() => void>();
  #snapshot: AccountSnapshot;
  #syncTask: Promise<SyncReport | undefined> | undefined;
  #consentQueue: Promise<unknown> = Promise.resolve();

  constructor(backend: Backend, persistence = new Persistence()) {
    this.#backend = backend;
    this.#persistence = persistence;
    this.#engine = backend.syncEngine;
    this.#snapshot = Object.freeze({
      email: undefined, operation: undefined, syncEnabled: !!this.#engine, accountSwitch: backend.accountSwitch,
      deviceRemoved: backend.deviceRemoved, deviceRemovalBlocked: backend.deviceRemovalBlocked,
      sync: idle, lastError: undefined, uploadRecordings: undefined, speechConsent: undefined, persistence: undefined,
    });
    backend.subscribe(() => {
      this.#backendChanged();
      // Rehearsal's consent prompt can write through the facade directly.
      // Re-read device settings, but never request a grant from an observer.
      if (!backend.deviceRemoved && this.#snapshot.operation !== "removing") {
        void this.refreshSafety().catch(() => undefined);
      }
    });
  }

  getSnapshot = (): AccountSnapshot => this.#snapshot;
  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  };

  #publish(change: Partial<AccountSnapshot>): void {
    const next = {...this.#snapshot, ...change};
    if (next.deviceRemoved) {
      next.email = undefined;
      next.uploadRecordings = undefined;
      next.speechConsent = undefined;
      next.persistence = undefined;
    }
    this.#snapshot = Object.freeze(next);
    for (const listener of [...this.#listeners]) listener();
  }

  #backendChanged(): void {
    const backend = this.#backend;
    const engineChanged = this.#engine !== backend.syncEngine;
    if (engineChanged) {
      this.#engine = backend.syncEngine;
      this.#generation++;
      this.#syncTask = undefined;
    }
    const removed = backend.deviceRemoved;
    const nextSwitch = backend.accountSwitch;
    const oldSwitch = this.#snapshot.accountSwitch;
    const switchChanged = oldSwitch?.confirmation !== nextSwitch?.confirmation || oldSwitch?.status !== nextSwitch?.status;
    if (removed) {
      const firstRemoval = !this.#snapshot.deviceRemoved;
      this.#settingsGeneration++;
      this.#auth = undefined;
      this.#publish({email: undefined, syncEnabled: false, accountSwitch: undefined, deviceRemoved: true,
        deviceRemovalBlocked: backend.deviceRemovalBlocked, sync: idle,
        ...(firstRemoval ? {lastError: undefined} : {}),
        uploadRecordings: undefined, speechConsent: undefined, persistence: undefined});
    } else if (engineChanged || switchChanged) {
      this.#publish({syncEnabled: !!this.#engine, accountSwitch: nextSwitch,
        ...(engineChanged ? {sync: idle, lastError: undefined} : {})});
    }
  }

  #live(): void {
    if (this.#backend.deviceRemoved || this.#snapshot.operation === "removing") throw new Error("Open a fresh library before continuing.");
  }

  #configured(config?: GoogleAuthConfig): GoogleAuth {
    if (config && this.#clientID !== config.clientID) {
      if (this.#auth) throw new Error("Google OAuth configuration is fixed for this library.");
      this.#auth = this.#backend.createGoogleAuth(config);
      this.#clientID = config.clientID;
    }
    if (!this.#auth) throw new Error("Google Drive is not configured.");
    return this.#auth;
  }

  /** Configure and restore a remembered account once. Does not open a Google popup or upload. */
  restore = async (config: GoogleAuthConfig): Promise<void> => {
    this.#live();
    await loadBackendServices();
    const auth = this.#configured(config);
    this.#restore ??= this.#accountOperation("restoring", async () => {
      const account = await auth.currentAccount;
      this.#publish({email: account?.email});
      if (account && !this.#backend.deviceRemoved) await this.#backend.startSync(auth);
    }).catch(() => { /* The safe error is already available in the snapshot. */ });
    return this.#restore;
  };

  /** Load GIS before the sign-in button is tapped. */
  prepare = async (config?: GoogleAuthConfig): Promise<void> => {
    this.#live();
    try { await loadBackendServices(); await this.#configured(config).prepare(); }
    catch (error) {
      const safe = syncError(error);
      if (!this.#backend.deviceRemoved) this.#publish({lastError: safe});
      throw new Error(safe.message);
    }
  };

  #invalidateSync(): void {
    this.#generation++;
    this.#syncTask = undefined;
    this.#publish({sync: idle, lastError: undefined});
  }

  async #accountOperation<T>(operation: NonNullable<AccountSnapshot["operation"]>, work: () => Promise<T>): Promise<T> {
    this.#live();
    if (this.#snapshot.operation) throw new Error("An account operation is already running.");
    this.#invalidateSync();
    this.#publish({operation});
    try { return await work(); }
    catch (error) {
      const safe = syncError(error);
      // A rejected removal must remain visible even after the facade retired.
      this.#publish({lastError: safe});
      throw new Error(safe.message);
    } finally {
      this.#backendChanged();
      this.#publish({operation: undefined});
    }
  }

  /** Call directly from the click/tap, after prepare. Never resolves a switch implicitly. */
  signIn = (config?: GoogleAuthConfig): Promise<void> => this.#accountOperation("signingIn", async () => {
    // Prepare has loaded it; awaiting only when it hasn't keeps the tap and the popup in one task.
    if (!backendServicesLoaded()) await loadBackendServices();
    const auth = this.#configured(config);
    const account = await auth.signIn();
    if (this.#backend.deviceRemoved) return;
    this.#publish({email: account.email});
    await this.#backend.startSync(auth);
  });

  startSync = (): Promise<void> => this.#accountOperation("startingSync", async () => {
    await loadBackendServices();
    const auth = this.#configured();
    this.#publish({email: (await auth.currentAccount)?.email});
    await this.#backend.startSync(auth);
  });

  stopSync = (): void => {
    this.#live();
    if (this.#snapshot.operation) throw new Error("An account operation is already running.");
    this.#backend.stopSync();
    this.#invalidateSync();
  };

  /** Pass the confirmation captured when the choice was displayed, even after a re-render. */
  resolveAccountSwitch = (choice: AccountSwitchChoice, confirmation: string): Promise<void> =>
    this.#accountOperation(choice === "clear" ? "removing" : "switching", async () => {
      await this.#backend.resolveAccountSwitch(choice, confirmation);
    });

  signOut = (): Promise<void> => this.#accountOperation("signingOut", async () => {
    await loadBackendServices();
    const auth = this.#configured();
    try { await this.#backend.signOut(auth); }
    finally { this.#publish({email: (await auth.currentAccount)?.email}); }
  });

  signOutAndRemoveData = (): Promise<void> => this.#accountOperation("removing", async () => {
    await this.#backend.signOutAndRemoveData(this.#auth);
  });

  /** Coalesce duplicate taps. Late reports from retired/replaced engines cannot change the current status. */
  syncNow = (): Promise<SyncReport | undefined> => {
    this.#live();
    if (this.#snapshot.operation || !this.#backend.syncEngine) return Promise.resolve(undefined);
    if (this.#syncTask) return this.#syncTask;
    const engine = this.#backend.syncEngine;
    const generation = this.#generation;
    const current = () => generation === this.#generation && engine === this.#backend.syncEngine && !this.#backend.deviceRemoved;
    this.#publish({sync: {kind: "syncing"}, lastError: undefined});
    const task = (async () => {
      try {
        const report = await this.#backend.syncNow();
        if (!current()) return undefined;
        if (!report) { this.#publish({sync: idle}); return undefined; }
        const copy = Object.freeze({...report});
        const error = report.errors > 0
          ? this.#backend.syncNetworkErrors.length
            ? syncError(new RemoteStoreError({kind: "network", message:
                this.#backend.syncNetworkErrors.find(message => timeoutMessage.kind === "network" && message === timeoutMessage.message) ?? ""}))
            : {reason: "partial" as const, message: "Some files could not sync. Try again."}
          : undefined;
        this.#publish({sync: error ? {kind: "error", report: copy} : {kind: "complete", report: copy}, lastError: error});
        return report;
      } catch (error) {
        if (!current()) return undefined;
        const safe = syncError(error);
        this.#publish({sync: {kind: "error"}, lastError: safe});
        throw new Error(safe.message);
      } finally {
        if (current()) this.#syncTask = undefined;
      }
    })();
    this.#syncTask = task;
    return task;
  };

  /** Read device choices on mount/resume; never request persistence or speech permission here. */
  refreshSafety = async (): Promise<void> => {
    this.#live();
    const generation = ++this.#settingsGeneration;
    const [uploadRecordings, speechConsent, persistence] = await Promise.all([
      AppSettings.uploadRecordings(this.#backend.database), this.#backend.speechConsent(),
      // The report cannot establish that every local edit/recording still has a current Drive copy.
      this.#persistence.status(false),
    ]);
    if (generation === this.#settingsGeneration && !this.#backend.deviceRemoved) {
      this.#publish({uploadRecordings, speechConsent, persistence});
    }
  };

  #setConsent(work: () => Promise<void>): Promise<void> {
    const task = this.#consentQueue.catch(() => undefined).then(async () => {
      this.#live();
      await work();
      await this.refreshSafety();
    });
    this.#consentQueue = task;
    return task;
  }

  setUploadRecordings = (enabled: boolean): Promise<void> =>
    this.#setConsent(() => AppSettings.setUploadRecordings(this.#backend.database, enabled));
  setSpeechConsent = (value: SpeechConsent): Promise<void> =>
    this.#setConsent(() => this.#backend.setSpeechConsent(value));

  /** Only call from a user tap. The Persistence object coalesces duplicate requests. */
  requestPersistence = async (): Promise<PersistenceStatus> => {
    this.#live();
    const status = await this.#persistence.afterFirstSave(false);
    // Discard a status read that began before the grant finished.
    this.#settingsGeneration++;
    if (!this.#backend.deviceRemoved) {
      this.#publish({persistence: status});
      await this.refreshSafety();
    }
    return status;
  };

  exportBackup = async (options?: {includeRecordings?: boolean}): Promise<Blob> => {
    this.#live();
    const { Backup } = await loadBackendServices();
    return new Backup(this.#backend.database).export(options);
  };

  importBackup = async (file: Blob): Promise<BackupImportResult> => {
    this.#live();
    if (this.#snapshot.operation) throw new Error("Wait for the account operation to finish.");
    const { Backup } = await loadBackendServices();
    const result = await new Backup(this.#backend.database).import(file);
    await Promise.all([this.#backend.documents.refresh(), this.#backend.refreshSettings(), this.refreshSafety()]);
    return result;
  };
}

const controllers = new WeakMap<Backend, AccountData>();
function useController(): AccountData {
  const backend = useBackend();
  let data = controllers.get(backend);
  if (!data) { data = new AccountData(backend); controllers.set(backend, data); }
  return data;
}

/** Supply the OAuth client ID at the account screen/root. Omit it for local safety settings. */
export function useAccount(config?: GoogleAuthConfig): AccountSnapshot {
  const data = useController();
  const clientID = config?.clientID;
  useEffect(() => {
    if (clientID) void data.restore({clientID}).catch(() => undefined);
    const refresh = () => { if (!data.getSnapshot().deviceRemoved) void data.refreshSafety().catch(() => undefined); };
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [data, clientID]);
  return useSyncExternalStore(data.subscribe, data.getSnapshot, data.getSnapshot);
}

export function useSyncStatus(): SyncStatus {
  const data = useController();
  const read = () => data.getSnapshot().sync;
  return useSyncExternalStore(data.subscribe, read, read);
}

export function useSyncError(): AccountError | undefined {
  const data = useController();
  const read = () => data.getSnapshot().lastError;
  return useSyncExternalStore(data.subscribe, read, read);
}

export function useAccountActions(): AccountData { return useController(); }
