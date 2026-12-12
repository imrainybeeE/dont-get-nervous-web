const localLocks = new WeakMap<IDBFactory, Set<string>>();

/** Hold a per-take Web Lock while a session or a recovery decision owns its journal.
 * The in-process fallback is for Node tests; without Web Locks a browser cannot safely recover across tabs. */
export class RehearsalLocks {
  readonly #local: Set<string>;
  readonly #locks: Pick<LockManager, "request"> | undefined;

  constructor(factory: IDBFactory, locks: Pick<LockManager, "request"> | undefined) {
    this.#locks = locks;
    this.#local = localLocks.get(factory) ?? new Set();
    localLocks.set(factory, this.#local);
  }

  get canRecover(): boolean { return this.#locks !== undefined || typeof document === "undefined"; }

  tryAcquire(takeID: string): Promise<(() => Promise<void>) | undefined> {
    if (this.#local.has(takeID)) return Promise.resolve(undefined);
    this.#local.add(takeID);
    let active = true;
    const clear = () => {
      if (active) { active = false; this.#local.delete(takeID); }
    };
    if (!this.#locks) return Promise.resolve(async () => clear());
    const locks = this.#locks;
    return new Promise((resolve, reject) => {
      const held = Promise.resolve().then(() =>
        locks.request("dontgetnervous-rehearsal:" + takeID, { ifAvailable: true }, async lock => {
          if (!lock) { clear(); resolve(undefined); return; }
          await new Promise<void>(done => {
            resolve(async () => { done(); await held.catch(() => undefined); clear(); });
          });
        }));

      void held.catch(error => { clear(); reject(error); });
    });
  }
}
