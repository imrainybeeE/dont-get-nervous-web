import { useId, useLayoutEffect, useRef } from "react";
import type { ReactNode, KeyboardEvent, RefObject } from "react";
import { motion } from "motion/react";
import { Button, type ButtonProps } from "./Button.tsx";
import { useCalmMotion, liftSpring, fade } from "./useCalmMotion.ts";
import "./Dialog.css";

export interface DialogAction {
  label: string; onClick: () => void; variant?: ButtonProps["variant"]; disabled?: boolean; busy?: boolean;
}
export interface DialogProps {
  open: boolean; onClose: () => void; title: string; children: ReactNode; actions?: readonly DialogAction[];
  /** Supply the opener when opening via a pointer on browsers that don't focus clicked buttons. */
  returnFocusRef?: RefObject<HTMLElement | null>;
}
export function Dialog({ open, onClose, title, children, actions = [], returnFocusRef }: DialogProps) {
  const id = useId(), dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const calm = useCalmMotion();
  useLayoutEffect(() => {
    const el = dialog.current;
    if (!open || !el) return;
    const opener = returnFocusRef?.current ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    if (!el.open) el.showModal();
    cancel.current?.focus();
    return () => {
      if (el.open) el.close();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [open, returnFocusRef]);
  const trap = (e: KeyboardEvent<HTMLDialogElement>) => {
    if (e.key !== "Tab") return;
    const controls = Array.from(e.currentTarget.querySelectorAll<HTMLElement>(
      'button:not(:disabled), a[href], input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex="0"]'
    )).filter(el => el.tabIndex >= 0 && el.getClientRects().length > 0 && !el.closest("[inert]"));
    // WebKit's default Tab policy skips buttons. Within a modal, explicitly
    // cycle every enabled control, including the checked radio in each group.
    const tabbable = controls.filter(el => {
      if (!(el instanceof HTMLInputElement) || el.type !== "radio" || !el.name) return true;
      const group = controls.filter(other => other instanceof HTMLInputElement &&
        other.type === "radio" && other.name === el.name && other.form === el.form) as HTMLInputElement[];
      return el === (group.find(other => other.checked) ?? group[0]);
    }).sort((a, b) => (a.tabIndex || Infinity) - (b.tabIndex || Infinity));
    e.preventDefault();
    if (!tabbable.length) return;
    const index = tabbable.findIndex(el => el === document.activeElement);
    const next = index < 0 ? (e.shiftKey ? tabbable.length - 1 : 0) :
      (index + (e.shiftKey ? -1 : 1) + tabbable.length) % tabbable.length;
    tabbable[next]?.focus();
  };
  return <dialog className="dgn-dialog" aria-labelledby={id} ref={dialog}
    onCancel={e => { e.preventDefault(); onClose(); }} onKeyDown={trap}>
    {open && <motion.div className="glass glass--dense dgn-dialog-panel"
      initial={{ opacity: 0, y: calm ? 0 : 12, scale: calm ? 1 : .98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }} transition={calm ? fade() : liftSpring()}>
      <h2 id={id}>{title}</h2>
      <div className="dgn-dialog-body">{children}</div>
      <div className="dgn-dialog-actions">
        <Button ref={cancel} variant="quiet" onClick={onClose}>Cancel</Button>
        {actions.map((action, i) => <Button key={i} variant={action.variant ?? "primary"}
          disabled={action.disabled} busy={action.busy} onClick={action.onClick}>{action.label}</Button>)}
      </div>
    </motion.div>}
  </dialog>;
}
