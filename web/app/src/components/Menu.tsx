import { useId, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { motion } from "motion/react";
import { Button } from "./Button.tsx";
import { useCalmMotion, quickSpring, fade } from "./useCalmMotion.ts";
import "./Menu.css";

export interface MenuItem {
  id: string; label: string; onSelect: () => void; icon?: ReactNode; disabled?: boolean;
}
export interface MenuProps { label: string; items: readonly MenuItem[]; disabled?: boolean; className?: string }

export function Menu({ label, items, disabled, className = "" }: MenuProps) {
  const id = useId(), triggerId = id + "-trigger";
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ left: 0, top: 0 });
  const trigger = useRef<HTMLButtonElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const direction = useRef<"first" | "last">("first");
  const search = useRef({ value: "", time: 0 });
  const calm = useCalmMotion();
  const enabled = () => Array.from(surface.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? []);
  const close = (restore: boolean) => { setOpen(false); if (restore) trigger.current?.focus(); };
  useLayoutEffect(() => {
    if (!open) return;
    const measure = () => {
      const a = trigger.current?.getBoundingClientRect(), b = surface.current;
      if (!a || !b) return;
      const width = b.offsetWidth, height = b.offsetHeight, gap = 8;
      const v = window.visualViewport;
      const x = v?.offsetLeft ?? 0, y = v?.offsetTop ?? 0;
      const right = x + (v?.width ?? window.innerWidth), bottom = y + (v?.height ?? window.innerHeight);
      const left = Math.max(x + gap, Math.min(a.left, right - width - gap));
      const top = Math.max(y + gap, Math.min(a.bottom + gap + height <= bottom ? a.bottom + gap : a.top - height - gap, bottom - height - gap));
      setPosition(previous => previous.left === left && previous.top === top ? previous : { left, top });
    };
    measure();
    const list = enabled();
    (direction.current === "last" ? list.at(-1) : list[0])?.focus({ preventScroll: true });
    if (!list.length) surface.current?.focus({ preventScroll: true });
    search.current = { value: "", time: 0 };
    const outside = (e: PointerEvent) => {
      if (e.target instanceof Node && !root.current?.contains(e.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", measure);
    document.addEventListener("scroll", measure, true);
    window.visualViewport?.addEventListener("resize", measure);
    window.visualViewport?.addEventListener("scroll", measure);
    const observer = new ResizeObserver(measure);
    if (trigger.current) observer.observe(trigger.current);
    if (surface.current) observer.observe(surface.current);
    return () => {
      observer.disconnect();
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("resize", measure);
      document.removeEventListener("scroll", measure, true);
      window.visualViewport?.removeEventListener("resize", measure);
      window.visualViewport?.removeEventListener("scroll", measure);
    };
  }, [open]);
  const onKeys = (e: KeyboardEvent<HTMLDivElement>) => {
    const list = enabled(), index = list.findIndex(item => item === document.activeElement);
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(true); return; }
    if (e.key === "Tab") { close(true); return; }
    if (["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) {
      e.preventDefault();
      if (list.length) {
        const next = e.key === "Home" ? 0 : e.key === "End" ? list.length - 1 :
          e.key === "ArrowDown" ? (index + 1) % list.length : (index < 0 ? list.length - 1 : (index - 1 + list.length) % list.length);
        list[next]?.focus();
      }
      return;
    }
    if (e.key.length === 1 && e.key !== " " && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      const now = performance.now(), key = e.key.toLocaleLowerCase();
      const previous = now - search.current.time < 500 ? search.current.value : "";
      const prefix = previous && [...previous].every(c => c === key) ? key : previous + key;
      search.current = { value: prefix, time: now };
      const ordered = [...list.slice(index + 1), ...list.slice(0, index + 1)];
      const match = ordered.find(item => (item.dataset.label ?? "").toLocaleLowerCase().startsWith(prefix));
      match?.focus();
    }
  };
  return <div className={`dgn-menu ${className}`} ref={root}>
    <Button ref={trigger} id={triggerId} disabled={disabled} aria-haspopup="menu" aria-expanded={open}
      aria-controls={open ? id : undefined}
      onPointerDown={e => { if (open) e.preventDefault(); }}
      onClick={() => { direction.current = "first"; if (open) close(true); else setOpen(true); }}
      onKeyDown={e => {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault(); direction.current = e.key === "ArrowUp" ? "last" : "first";
          if (open) (direction.current === "last" ? enabled().at(-1) : enabled()[0])?.focus();
          else setOpen(true);
        }
      }}>{label}<svg aria-hidden="true" className="icon" viewBox="0 0 16 16" strokeLinecap="round" strokeLinejoin="round"><path d="m4 6 4 4 4-4"/></svg></Button>
    {open && <div className="dgn-menu-position" style={position}>
      <motion.div id={id} ref={surface} role="menu" aria-labelledby={triggerId} tabIndex={-1}
        className="glass glass--dense menu dgn-menu-surface" onKeyDown={onKeys}
        onBlur={e => { if (e.relatedTarget !== trigger.current && !e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}
        initial={{ opacity: 0, y: calm ? 0 : -6, scale: calm ? 1 : .96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }} transition={calm ? fade() : quickSpring()}>
        {items.map(item => <button key={item.id} type="button" role="menuitem" tabIndex={-1}
          data-label={item.label} disabled={item.disabled} className="row dgn-menu-item"
          onClick={() => { close(true); item.onSelect(); }}>
          {item.icon && <span aria-hidden="true">{item.icon}</span>}<span>{item.label}</span>
        </button>)}
      </motion.div>
    </div>}
  </div>;
}
