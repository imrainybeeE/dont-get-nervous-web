import { useSyncExternalStore } from "react";
import type { Observable } from "../../../src/Support/Observable.ts";

/** Re-renders when a backend object that extends Support/Observable changes, and reads `select` from it. */
export function useObservable<O extends Observable, T>(object: O, select: (object: O) => T): T {
  useSyncExternalStore(
    (listener) => object.subscribe(listener),
    () => object.revision,
    () => object.revision,
  );
  return select(object);
}
