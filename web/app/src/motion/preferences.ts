export interface MotionPreferences {
  readonly reduced: boolean;
  getSnapshot(): boolean;
  subscribe(listener: (reduced: boolean) => void): () => void;
}

export interface MotionPreferenceSource {
  read(): boolean;
  subscribe(listener: () => void): () => void;
}

export function createMotionPreferences(source: MotionPreferenceSource): MotionPreferences & { dispose(): void } {
  let reduced = source.read();
  const listeners = new Set<(reduced: boolean) => void>();
  const unsubscribe = source.subscribe(() => {
    const next = source.read();
    if (next === reduced) return;
    reduced = next;
    for (const listener of [...listeners]) listener(reduced);
  });
  return {
    get reduced() { return reduced; },
    getSnapshot: () => reduced,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    dispose() { unsubscribe(); listeners.clear(); },
  };
}

export function browserMotionSource(root: HTMLElement, query: MediaQueryList): MotionPreferenceSource {
  return {
    read: () => query.matches || root.dataset.motion === "calm",
    subscribe(listener) {
      query.addEventListener("change", listener);
      const observer = new MutationObserver(listener);
      observer.observe(root, { attributes: true, attributeFilter: ["data-motion"] });
      return () => {
        query.removeEventListener("change", listener);
        observer.disconnect();
      };
    },
  };
}

export const motionPreferences = createMotionPreferences(
  typeof document !== "undefined" && typeof matchMedia === "function"
    ? browserMotionSource(document.documentElement, matchMedia("(prefers-reduced-motion: reduce)"))
    : { read: () => false, subscribe: () => () => {} },
);
