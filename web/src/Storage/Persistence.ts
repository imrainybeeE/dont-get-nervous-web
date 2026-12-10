// Browsers can evict best-effort IndexedDB storage. Persistence is an
// origin-wide grant, not a guarantee against deliberate clearing by the user.
export interface PersistenceStorage {
  persisted?(): Promise<boolean>;
  persist?(): Promise<boolean>;
  estimate?(): Promise<{ usage?: number; quota?: number }>;
}
export interface PersistenceStatus {
  status: "protected" | "atRisk" | "synced" | "unknown";
  persisted: boolean | undefined;
  usage: number | undefined;
  quota: number | undefined;
}
function browserStorage(): PersistenceStorage | undefined {
  try { return globalThis.navigator?.storage; } catch { return undefined; }
}
async function attempt<T>(read: () => Promise<T> | undefined): Promise<T | undefined> {
  try { return await read(); } catch { return undefined; }
}
function size(value: number | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}
function decision(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

/** Call status on startup/resume. Pass true only when Drive has a confirmed
 * current copy (a signed-in account alone does not guarantee a successful sync).
 * Call afterFirstSave only after a successful save, preferably from its user gesture. */
export class Persistence {
  private requested = false;
  private pending?: Promise<PersistenceStatus>;
  private readonly storage: PersistenceStorage | undefined;
  constructor(storage: PersistenceStorage | undefined = browserStorage()) { this.storage = storage; }

  async status(driveSynced: boolean): Promise<PersistenceStatus> {
    const [persisted, estimate] = await Promise.all([
      attempt(() => this.storage?.persisted?.()),
      attempt(() => this.storage?.estimate?.()),
    ]);
    return this.result(driveSynced, decision(persisted), estimate);
  }

  async afterFirstSave(driveSynced: boolean): Promise<PersistenceStatus> {
    if (!this.pending && !this.requested) {
      this.requested = true;
      this.pending = (async () => {
        // Do not wait for quota estimation before asking for the grant.
        const initial = decision(await attempt(() => this.storage?.persisted?.()));
        const granted = initial === true ? true : decision(await attempt(() => this.storage?.persist?.()));
        const current = await this.status(driveSynced);
        return this.result(driveSynced, current.persisted ?? granted ?? initial, current);
      })().finally(() => { this.pending = undefined; });
    }
    const current = await (this.pending ?? this.status(driveSynced));
    return this.result(driveSynced, current.persisted, current);
  }

  private result(driveSynced: boolean, persisted: boolean | undefined, estimate?: { usage?: number | undefined; quota?: number | undefined }): PersistenceStatus {
    return {
      status: persisted === true ? "protected" : driveSynced ? "synced" : persisted === false ? "atRisk" : "unknown",
      persisted, usage: size(estimate?.usage), quota: size(estimate?.quota),
    };
  }
}
