/** Observable state: views subscribe, and the object calls `changed()` after its state changes.
 *  Fits React's `useSyncExternalStore` and similar. */
export class Observable {
  readonly #listeners = new Set<() => void>();
  #revision = 0;

  get revision(): number { return this.#revision; }

  /** Calls `listener` after every change; returns a function that stops it. */
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  protected changed(): void {
    this.#revision++;
    for (const listener of [...this.#listeners]) listener();
  }
}
