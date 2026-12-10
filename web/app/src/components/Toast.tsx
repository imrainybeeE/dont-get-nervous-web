import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { IconButton } from "./IconButton.tsx";
import { useCalmMotion, toastSpring, fade } from "./useCalmMotion.ts";
import "./Toast.css";

export interface ToastNotice {
  message: string; action?: { label: string; onClick: () => void }; durationMs?: number;
  /** What the notice is about ("document:<id>"), so it can be withdrawn once it no longer holds (useWithdrawToast). */
  subject?: string;
}
interface QueuedToast extends ToastNotice { id: number }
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

export function Toast({ notice, onDismiss }: { notice: ToastNotice; onDismiss: () => void }) {
  const [hover, setHover] = useState(false), [focused, setFocused] = useState(false);
  const remaining = useRef(notice.durationMs ?? noticeMs(!!notice.action));
  const previousFocus = useRef<HTMLElement | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const callback = useRef(onDismiss);
  const calm = useCalmMotion();
  useEffect(() => { callback.current = onDismiss; }, [onDismiss]);
  useEffect(() => {
    if (hover || focused) return;
    const start = performance.now();
    const timer = window.setTimeout(() => callback.current(), Math.max(0, remaining.current));
    return () => { window.clearTimeout(timer); remaining.current -= performance.now() - start; };
  }, [hover, focused]);
  const dismiss = (action?: () => void) => {
    if (root.current?.contains(document.activeElement) && previousFocus.current?.isConnected) previousFocus.current.focus({ preventScroll: true });
    onDismiss();
    action?.();
  };
  return <motion.div ref={root} className="glass glass--dense toast dgn-toast" layout="position" initial={{ opacity: 0, y: calm ? 0 : 6, scale: calm ? 1 : .96 }}
    animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, scale: calm ? 1 : .96 }} transition={calm ? fade() : toastSpring()}
    onPointerEnter={e => { if (e.pointerType !== "touch") setHover(true); }} onPointerLeave={() => setHover(false)}
    onFocus={e => {
      if (!e.currentTarget.contains(e.relatedTarget)) {
        previousFocus.current = e.relatedTarget instanceof HTMLElement ? e.relatedTarget : null;
        setFocused(true);
      }
    }} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false); }}
    onKeyDown={e => { if (e.key === "Escape") { e.stopPropagation(); dismiss(); } }}>
    <span className="dgn-toast-message">{notice.message}</span>
    {notice.action && <button type="button" className="toast-action" onClick={() => dismiss(notice.action?.onClick)}>{notice.action.label}</button>}
    <IconButton label="Dismiss notification" variant="quiet" size="small" className="toast-dismiss" onClick={() => dismiss()}
      icon={<svg className="icon" viewBox="0 0 20 20"><path d="m5 5 10 10M15 5 5 15"/></svg>}/>
  </motion.div>;
}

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
  return <ToastContext.Provider value={push}><WithdrawContext.Provider value={withdraw}>
    {children}
    <div className="sr-only dgn-toast-live" role="status" aria-live="polite" aria-atomic="true">{newest?.message ?? ""}{newest?.action ? ` Action available: ${newest.action.label}.` : ""}</div>
    <div className="dgn-toast-viewport" aria-label="Notifications">
      <AnimatePresence initial={false}>
        {queue.map(item => <Toast key={item.id} notice={item} onDismiss={() => dismiss(item.id)} />)}
      </AnimatePresence>
    </div>
  </WithdrawContext.Provider></ToastContext.Provider>;
}
