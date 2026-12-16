import { useLayoutEffect, useRef, type ReactNode } from "react";
import { BackIcon, CloseIcon } from "../icons/Icons.tsx";
import { motionPreferences } from "../motion/preferences.ts";
import "./ModalSheet.css";
import { durationMs } from "../motion/duration.ts";

// Interrupting reverses from wherever the element is: each animation starts at the computed style.
type Snapshot = { transform: string; opacity: string } | undefined;
function move(el: HTMLElement, show: boolean, keyframes: (from: Snapshot) => Keyframe[], timing: KeyframeAnimationOptions) {
  const running = el.getAnimations();
  const style = getComputedStyle(el);
  const from: Snapshot = running.length ? { transform: style.transform, opacity: style.opacity } : undefined;
  running.forEach(animation => animation.cancel());
  if (motionPreferences.reduced) return el.animate([{ opacity: from?.opacity ?? (show ? 0 : 1) }, { opacity: show ? 1 : 0 }], { duration: 100, fill: "forwards" });
  return el.animate(keyframes(from), { ...timing, fill: "forwards" });
}
function springOf(el: HTMLElement) {
  const style = getComputedStyle(el);
  return { duration: durationMs(style, "--duration-spring-panel"), easing: style.getPropertyValue("--ease-spring-panel").trim() };
}

// Safari doesn't focus a button it clicks, so the dialog has nothing to give focus back to when it closes: the last
// control pressed stands in for it.
let pressed: HTMLElement | null = null;
if (typeof document !== "undefined") document.addEventListener("pointerdown", event => {
  pressed = event.target instanceof Element ? event.target.closest<HTMLElement>("button, a[href], [tabindex]") : null;
}, true);

export interface ModalSheetProps {
  open: boolean;
  labelledBy: string;
  /** Close, Escape and the dim all ask; the owner decides (for example after a discard guard). */
  onRequestClose(): void;
  /** Shown after the closing motion ends, to reset the sheet's own state. */
  onClosed?(): void;
  onBack?(): void;
  /** Stays in view below the scrolling content: the sheet's own actions. */
  footer?: ReactNode;
  className?: string;
  children: ReactNode;
}

/** A sheet that rises from the bottom, as tall as its content up to the viewport, as a native modal dialog so the page
 * behind is inert. Focus starts on the element marked data-autofocus; data-autofocus="select" also selects its text. */
export function ModalSheet({ open, labelledBy, onRequestClose, onClosed, onBack, footer, className = "", children }: ModalSheetProps) {
  const layer = useRef<HTMLDialogElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const dim = useRef<HTMLDivElement>(null);
  const closed = useRef(onClosed);
  closed.current = onClosed;
  const opener = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const dialog = layer.current, panel = sheet.current, shade = dim.current;
    if (!dialog || !panel || !shade) return;
    if (!open && !dialog.open) return;
    const fade = { duration: durationMs(getComputedStyle(panel), "--duration-sheet-dim"), easing: "linear" };
    if (open && !dialog.open) {
      const active = document.activeElement;
      opener.current = active instanceof HTMLElement && active !== document.body ? active : pressed;
      dialog.showModal();
      const first = panel.querySelector<HTMLElement>("[data-autofocus]");
      first?.focus({ preventScroll: true });
      if (first instanceof HTMLInputElement && first.dataset.autofocus === "select") first.select();
    }
    move(shade, open, from => [{ opacity: from?.opacity ?? (open ? 0 : 1) }, { opacity: open ? 1 : 0 }], fade);
    const slide = move(panel, open, from => [{ transform: from?.transform ?? (open ? "translateY(100%)" : "translateY(0)") }, { transform: open ? "translateY(0)" : "translateY(100%)" }], springOf(panel));
    if (!open) slide.finished.then(() => {
      if (!layer.current?.open) return;
      layer.current.close();
      const back = opener.current;
      // WebKit can leave focus on the closed dialog's own button rather than the page.
      const lost = !document.activeElement || document.activeElement === document.body || layer.current.contains(document.activeElement);
      if (lost && back?.isConnected) back.focus({ preventScroll: true });
      closed.current?.();
    }, () => undefined);
  }, [open]);
  // When the content changes height (the next step, an error), the top edge glides to its new place.
  useLayoutEffect(() => {
    const panel = sheet.current;
    if (!panel) return;
    let height = panel.offsetHeight;
    const observer = new ResizeObserver(() => {
      const next = panel.offsetHeight, by = next - height;
      height = next;
      if (!layer.current?.open || Math.abs(by) < 1 || motionPreferences.reduced || panel.getAnimations().some(animation => animation.playState === "running")) return;
      panel.animate([{ transform: `translateY(${by}px)` }, { transform: "translateY(0)" }], springOf(panel));
    });
    observer.observe(panel);
    return () => observer.disconnect();
  }, []);
  return <dialog ref={layer} className="modal-sheet-layer" aria-labelledby={labelledBy}
    onCancel={event => {
      // React passes a nested dialog's cancel up the component tree; that one belongs to the nested dialog.
      if (event.target !== event.currentTarget) return;
      event.preventDefault(); onRequestClose();
    }}>
    <div ref={dim} className="modal-sheet-dim" onClick={onRequestClose}/>
    <div ref={sheet} className={`modal-sheet ${className}`}>
      <header className="modal-sheet-top">
        {onBack ? <button type="button" className="glass round" aria-label="Back" onClick={onBack}><BackIcon/></button> : <span/>}
        <button type="button" className="glass round" aria-label="Close" onClick={onRequestClose}><CloseIcon/></button>
      </header>
      <div className="modal-sheet-scroll">{children}</div>
      {footer && <footer className="modal-sheet-footer">{footer}</footer>}
    </div>
  </dialog>;
}
