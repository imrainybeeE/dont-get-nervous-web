import { createContext, useCallback, useContext, useRef, useState } from "react";
import type { ReactNode } from "react";
import { motionParts, useLazyModule } from "../lazyModules.ts";
import "./Toast.css";

export interface ToastNotice {
  message: string; action?: { label: string; onClick: () => void }; durationMs?: number;
  /** What the notice is about ("document:<id>"), so it can be withdrawn once it no longer holds (useWithdrawToast). */
  subject?: string;
}
export interface QueuedToast extends ToastNotice { id: number }
type PushToast = (notice: ToastNotice) => void;
const ToastContext = createContext<PushToast | null>(null);
const WithdrawContext = createContext<(subject: string) => void>(() => undefined);
/** Removes the notices about `subject`: an Undo for a speech deleted for good, or restored another way, would do nothing. */
export const useWithdrawToast = () => useContext(WithdrawContext);
export function useToast(): PushToast {
  const push = useContext(ToastContext);
  if (!push) throw new Error("useToast requires ToastProvider");
  return push;
}

/** Hands this provider's notices to another notice system (the workspace's own), so two never sit in the same spot. */
export function ToastBridge({ push, children }: { push: PushToast; children: ReactNode }) {
  return <ToastContext.Provider value={push}>{children}</ToastContext.Provider>;
}

/** How long a notice stays, the same on every screen: long enough to reach its action. */
export const noticeMs = (action: boolean) => action ? 10000 : 5000;

/** Toasts stack, newest nearest the bottom edge, so a new one never hides an older one's Undo. */
const stackLimit = 3;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [queue, setQueue] = useState<QueuedToast[]>([]);
  const next = useRef(0);
  const push = useCallback<PushToast>(notice => {
    const id = ++next.current;
    // A new notice replaces earlier ones that only told something (they may be stale, as "Made …" is once that copy
    // is deleted); those with an Undo still running stay.
    setQueue(items => [...items.filter(item => item.action), { ...notice, id }].slice(-stackLimit));
  }, []);
  const dismiss = useCallback((id: number) => setQueue(items => items.filter(item => item.id !== id)), []);
  const withdraw = useCallback((subject: string) => setQueue(items => items.filter(item => item.subject !== subject)), []);
  const newest = queue.at(-1);
  const parts = useLazyModule(motionParts, queue.length > 0).module;
  return <ToastContext.Provider value={push}><WithdrawContext.Provider value={withdraw}>
    {children}
    <div className="sr-only dgn-toast-live" role="status" aria-live="polite" aria-atomic="true">{newest?.message ?? ""}{newest?.action ? ` Action available: ${newest.action.label}.` : ""}</div>
    <div className="dgn-toast-viewport" aria-label="Notifications">
      {parts && <parts.ToastStack queue={queue} dismiss={dismiss} />}
    </div>
  </WithdrawContext.Provider></ToastContext.Provider>;
}
