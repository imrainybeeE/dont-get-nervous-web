// What is drawn with Motion (motion/react), kept out of the first page: no screen shows a notice or a confirmation on
// arrival, and this loads while Home is idle (lazyModules.ts).
import { useEffect, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { IconButton } from "./IconButton.tsx";
import { useCalmMotion, toastSpring, liftSpring, fade } from "./useCalmMotion.ts";
import { noticeMs, type QueuedToast, type ToastNotice } from "./Toast.tsx";

function Toast({ notice, onDismiss }: { notice: ToastNotice; onDismiss: () => void }) {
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

export function ToastStack({ queue, dismiss }: { queue: readonly QueuedToast[]; dismiss: (id: number) => void }) {
  // Notices already waiting when this arrived enter as any new one does.
  const [initial] = useState(queue.length > 0);
  return <AnimatePresence initial={initial}>
    {queue.map(item => <Toast key={item.id} notice={item} onDismiss={() => dismiss(item.id)} />)}
  </AnimatePresence>;
}

export function DialogPanel({ children }: { children: ReactNode }) {
  const calm = useCalmMotion();
  return <motion.div className="glass glass--dense dgn-dialog-panel"
    initial={{ opacity: 0, y: calm ? 0 : 12, scale: calm ? 1 : .98 }}
    animate={{ opacity: 1, y: 0, scale: 1 }} transition={calm ? fade() : liftSpring()}>
    {children}
  </motion.div>;
}
