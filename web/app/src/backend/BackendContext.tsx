import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Backend, type BackendOptions } from "./Backend.ts";

const Context = createContext<Backend | undefined>(undefined);
type Opening = { kind: "opening" } | { kind: "ready"; backend: Backend } | { kind: "error"; error: unknown };

export interface BackendProviderProps {
  children: ReactNode;
  /** Opening options are fixed for this provider's lifetime. */
  options?: BackendOptions;
  renderError: (error: unknown, retry: () => void) => ReactNode;
  renderLoading?: () => ReactNode;
}

/** Opens one backend per mounted app, including React StrictMode's effect replay. */
export function BackendProvider({ children, options, renderError, renderLoading }: BackendProviderProps) {
  const initialOptions = useRef(options);
  const opening = useRef<Promise<Backend> | undefined>(undefined);
  const mounted = useRef(false);
  const [state, setState] = useState<Opening>({ kind: "opening" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    mounted.current = true;
    let active = true;
    const promise = opening.current ??= Backend.open(initialOptions.current);
    void promise.then(
      (backend) => { if (active) setState({ kind: "ready", backend }); },
      (error: unknown) => { if (active) setState({ kind: "error", error }); },
    );
    return () => {
      active = false;
      mounted.current = false;
      // StrictMode immediately sets up the effect again. Close only after a real unmount.
      void promise.then((backend) => { if (!mounted.current) backend.close(); }, () => undefined);
    };
  }, [attempt]);

  if (state.kind === "error") return <>{renderError(state.error, () => {
    opening.current = undefined;
    setState({kind:"opening"});
    setAttempt(value => value + 1);
  })}</>;
  if (state.kind === "opening") return <>{renderLoading?.() ?? <p role="status">Opening your library…</p>}</>;
  return <Context.Provider value={state.backend}>{children}</Context.Provider>;
}

export function useBackend(): Backend {
  const backend = useContext(Context);
  if (!backend) throw new Error("useBackend must be used inside BackendProvider.");
  return backend;
}

/** An editor route renders the current owner and recovery state rather than trusting its original document ID. */
export function useTabEditor() {
  const editor = useBackend().tabEditor;
  const subscribe = useCallback((listener: () => void)=>editor.subscribe(listener),[editor]);
  const state = useSyncExternalStore(subscribe,editor.getSnapshot,editor.getSnapshot);
  return {editor,state};
}
