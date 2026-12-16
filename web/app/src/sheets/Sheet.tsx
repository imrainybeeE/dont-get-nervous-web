// A sheet that slides up over the script, like the take report: Takes, Script options, Drill a part, Judge round.
import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { CloseIcon } from "../icons/Icons.tsx";
import { present } from "../motion/presence.ts";
import "./sheet.css";
import { useKeepFocus } from "../components/keepFocus.ts";
import { durationMs } from "../motion/duration.ts";

export interface SheetProps {
  title: string;
  open: boolean;
  onClose(): void;
  /** Shown at the start of the top bar, next to the title. */
  detail?: ReactNode;
  /** Stays at the bottom while the content scrolls: the sheet's main action. */
  footer?: ReactNode;
  children: ReactNode;
}

export function Sheet({ title, open, onClose, detail, footer, children }: SheetProps) {
  const sheet = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const closeCallback = useRef(onClose);
  closeCallback.current = onClose;

  useLayoutEffect(() => {
    const element = sheet.current;
    if (!element) return;
    const style = getComputedStyle(element);
    const timing = {
      duration: durationMs(style, "--duration-spring-panel"),
      easing: style.getPropertyValue("--ease-spring-panel").trim(),
    };
    present(element, open, {
      enter: [{ transform: "translateY(100%)" }, { transform: "translateY(0)" }],
      exit: [{ transform: "translateY(0)" }, { transform: "translateY(100%)" }],
      timing, exitTiming: timing,
    });
    if (open) {
      if (!element.contains(document.activeElement)) previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      close.current?.focus({ preventScroll: true });
    } else {
      // What opened the sheet may have gone or be hidden by now (the report a sheet reopened from): More, which
      // opens every sheet, takes focus instead of the page.
      const back = previousFocus.current;
      const usable = back !== document.body && back?.isConnected && !back.closest("[inert], [hidden]") && back.getClientRects().length > 0;
      (usable ? back : document.querySelector<HTMLElement>("#more"))?.focus({ preventScroll: true });
      previousFocus.current = null;
    }
  }, [open]);

  // A control that goes away with focus in it (a footer that changes with the step, a removed row) fires no blur, so
  // focus would drop to the page behind; it goes to the sheet's main action instead, else its close button.
  const keepFocus = useKeepFocus(open, () => {
    const footer = sheet.current?.querySelector(".slab-sheet-footer");
    (footer?.querySelector<HTMLElement>(".sheet-primary:not(:disabled)") ?? footer?.querySelector<HTMLElement>("button:not(:disabled)") ?? close.current)?.focus({ preventScroll: true });
  });

  useEffect(() => {
    if (!open) return;
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        closeCallback.current();
      } else if (event.key === "Tab" && sheet.current?.contains(document.activeElement)) {
        // Safari's default keyboard setting skips buttons; the sheet keeps its own reading order. It isn't modal (the
        // sidebar and coach stay usable beside it), so Tab past either end leaves it as the pointer can.
        const controls = Array.from(sheet.current.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, a[href], [tabindex='0']"))
          .filter(control => control.tabIndex >= 0 && control.getClientRects().length > 0);
        const index = controls.indexOf(document.activeElement as HTMLElement);
        const next = controls[index + (event.shiftKey ? -1 : 1)];
        if (index >= 0 && next) {
          event.preventDefault();
          event.stopPropagation();
          next.focus();
        }
      }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [open]);

  // Notices rest above an open sheet's footer, its main action. Its layout height, not its place: the sheet may still
  // be sliding in.
  const hasFooter = !!footer;
  useEffect(() => {
    const element = sheet.current?.querySelector<HTMLElement>(".slab-sheet-footer");
    if (!open || !hasFooter || !element) return;
    const root = document.documentElement;
    const measure = () => root.style.setProperty("--space-sheet-footer", `${element.offsetHeight}px`);
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    window.addEventListener("resize", measure);
    measure();
    return () => { observer.disconnect(); window.removeEventListener("resize", measure); root.style.removeProperty("--space-sheet-footer"); };
  }, [open, hasFooter]);

  return <div className="slab-sheet" ref={sheet} hidden inert={!open} role="dialog" aria-label={title}
    {...keepFocus}>
    <header className="slab-sheet-top">
      <div><strong>{title}</strong>{detail}</div>
      <button type="button" ref={close} className="glass round" aria-label={`Close ${title.toLowerCase()}`} onClick={onClose}><CloseIcon /></button>
    </header>
    <div className="slab-sheet-scroll">
      <div className="slab-sheet-content">{children}</div>
    </div>
    {footer && <footer className="slab-sheet-footer"><div>{footer}</div></footer>}
  </div>;
}
