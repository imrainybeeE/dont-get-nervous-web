// Secrets live in the database's "secrets" store,
// on this device only. That store is never synced, and no secret goes into a record, a log or an error message.
import type { ProviderID, SecretStore } from "../CoachAgent/index.ts";
import { requestResult, type CoachDatabase } from "./Schema.ts";

export type SecretVaultErrorReason =
  /** This browser offers no usable IndexedDB (a private window that blocks it, for example). */
  | { kind: "unavailable" }
  | { kind: "failed"; name: string };

/** Never carries the secret: only what went wrong. */
export class SecretVaultError extends Error {
  readonly reason: SecretVaultErrorReason;
  constructor(reason: SecretVaultErrorReason) {
    super(`SecretVaultError.${reason.kind}${reason.kind === "failed" ? `: ${reason.name}` : ""}`);
    this.name = "SecretVaultError";
    this.reason = reason;
  }

  get isUnavailable(): boolean {
    return this.reason.kind === "unavailable";
  }

  static from(error: unknown): SecretVaultError {
    if (error instanceof SecretVaultError) return error;
    const name = error instanceof Error ? error.name : "Error";
    return new SecretVaultError(name === "InvalidStateError" || name === "SecurityError" ? { kind: "unavailable" } : { kind: "failed", name });
  }
}

/** One secret on this device. Its `read`, `write` and `delete` also back
 *  GoogleSync's token storage. */
export class SecretItem {
  readonly database: CoachDatabase;
  readonly service: string;
  readonly account: string;

  constructor(database: CoachDatabase, service: string, account: string) {
    this.database = database;
    this.service = service;
    this.account = account;
  }

  read(): Promise<Uint8Array | undefined> {
    return this.run("readonly", (store) => requestResult<Uint8Array | undefined>(store.get(this.key)));
  }

  async write(data: Uint8Array): Promise<void> {
    await this.run("readwrite", (store) => requestResult(store.put(data.slice(), this.key)));
  }

  async delete(): Promise<void> {
    await this.run("readwrite", (store) => requestResult(store.delete(this.key)));
  }

  /** Writes `data` only if `isCurrent` accepts the stored value, in one transaction. */
  replace(data: Uint8Array, isCurrent: (stored: Uint8Array | undefined) => boolean): Promise<boolean> {
    return this.run("readwrite", async (store) => {
      if (!isCurrent(await requestResult<Uint8Array | undefined>(store.get(this.key)))) return false;
      await requestResult(store.put(data.slice(), this.key));
      return true;
    });
  }

  private get key(): string[] {
    return [this.service, this.account];
  }

  private async run<T>(mode: IDBTransactionMode, body: (store: IDBObjectStore) => Promise<T>): Promise<T> {
    try {
      return await this.database.withContext(["secrets"], mode, (context) => body(context.transaction.objectStore("secrets")));
    } catch (error) {
      throw SecretVaultError.from(error);
    }
  }
}

/** AI provider API keys, one item per provider. `secret` is a synchronous snapshot for the screens, loaded by `open`;
 *  `readSecret` reads the stored key itself, so a key removed in another tab is never sent. `setSecret` changes the
 *  snapshot at once and saves in the background; `flush` waits for the saves and throws the first one that failed. */
export class DeviceSecretStore implements SecretStore {
  static readonly defaultService = "dontgetnervous.apikeys";
  static readonly providers: readonly ProviderID[] = ["openRouter", "claude", "gemini"];

  readonly database: CoachDatabase;
  readonly service: string;
  private readonly keys = new Map<ProviderID, string>();
  private saving: Promise<void> = Promise.resolve();
  private failure: SecretVaultError | undefined;

  private constructor(database: CoachDatabase, service: string) {
    this.database = database;
    this.service = service;
  }

  static async open(database: CoachDatabase, service: string = DeviceSecretStore.defaultService): Promise<DeviceSecretStore> {
    const store = new DeviceSecretStore(database, service);
    for (const provider of DeviceSecretStore.providers) {
      const data = await store.item(provider).read();
      if (data !== undefined) store.keys.set(provider, new TextDecoder().decode(data));
    }
    return store;
  }

  secret(provider: ProviderID): string | undefined {
    return this.keys.get(provider);
  }

  async readSecret(provider: ProviderID): Promise<string | undefined> {
    await this.saving;
    const data = await this.item(provider).read();
    if (data === undefined) {
      this.keys.delete(provider);
      return undefined;
    }
    const value = new TextDecoder().decode(data);
    this.keys.set(provider, value);
    return value;
  }

  setSecret(value: string | undefined, provider: ProviderID): void {
    const item = this.item(provider);
    if (value !== undefined && value !== "") {
      this.keys.set(provider, value);
      const data = new TextEncoder().encode(value);
      this.enqueue(() => item.write(data));
    } else {
      this.keys.delete(provider);
      this.enqueue(() => item.delete());
    }
  }

  /** Waits for every `setSecret` so far to be saved. */
  async flush(): Promise<void> {
    await this.saving;
    const failure = this.failure;
    this.failure = undefined;
    if (failure) throw failure;
  }

  private enqueue(save: () => Promise<void>): void {
    this.saving = this.saving.then(save).catch((error: unknown) => {
      this.failure ??= SecretVaultError.from(error);
    });
  }

  private item(provider: ProviderID): SecretItem {
    return new SecretItem(this.database, this.service, provider);
  }
}
