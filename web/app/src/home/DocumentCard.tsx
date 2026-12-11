import { useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import { IconButton } from "../components/IconButton.tsx";
import { useToast } from "../components/Toast.tsx";
import { useDocumentActions, type DocumentView } from "../data/documents.ts";
import { MoreIcon } from "../icons/Icons.tsx";
import { archive, documentHash, duplicate, languageNames, menuPlacement, previewText, remove, rename, type Box, type MenuAnchor } from "./homeLogic.ts";
import type { EvidenceLine } from "./useCardEvidence.ts";
import { markOpening } from "../motion/routeTransition.ts";
import { menuOrigin, openMenu, useMenuExit } from "./menuMotion.ts";
import { CopyName } from "../components/CopyName.tsx";

type Arm = (card: HTMLElement, event: { pointerId: number; clientX: number; clientY: number }, touch: boolean, onStart: () => void) => void;
type Opened = { by: "pointer" | "keys" } | { by: "press"; x: number; y: number };

const box = (element: Element): Box => {
  const { left, top, right, bottom } = element.getBoundingClientRect();
  return { left, top, right, bottom };
};
/** The screen a menu may use: above any notices showing at its foot, which sit over menus and would hide its items. */
function visibleArea(): Box {
  const view = window.visualViewport;
  const left = view?.offsetLeft ?? 0, top = view?.offsetTop ?? 0;
  const bottom = top + (view?.height ?? window.innerHeight);
  const notices = document.querySelector<HTMLElement>(".dgn-toast-viewport");
  const above = notices?.childElementCount ? notices.getBoundingClientRect().top : bottom;
  return { left, top, right: left + (view?.width ?? window.innerWidth), bottom: Math.min(bottom, above) };
}

export function DocumentCard({ document, evidence, index, count: cards, dragging, onArm, onMove }: {
  document: DocumentView; evidence: EvidenceLine | undefined; index: number; count: number; dragging: boolean; onArm: Arm; onMove(by: -1 | 1): void;
}) {
  const actions = useDocumentActions(), toast = useToast();
  const tab = document.tabs[0], hash = documentHash(document);
  const [editing, setEditing] = useState(false);
  const [opened, setOpened] = useState<Opened>();
  const [place, setPlace] = useState<{ left: number; top: number }>();
  const [draft, setDraft] = useState(document.title);
  const root = useRef<HTMLLIElement>(null), more = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLTextAreaElement>(null), menu = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLButtonElement>(null);
  const editingNow = useRef(false);
  const press = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number; pointerId: number } | undefined>(undefined);
  const suppressClick = useRef(false);
  // The finger that opened the menu by a long press is still down or just lifted: its click must not pick an item.
  const openingTouch = useRef(false);
  const menuID = useId();
  const open = !!opened;
  const drawn = useMenuExit(open, menu);
  const stopPress = () => { if (press.current) clearTimeout(press.current.timer); press.current = undefined; };
  useEffect(() => () => { if (press.current) clearTimeout(press.current.timer); }, []);
  useLayoutEffect(() => {
    const surface = menu.current;
    // A closing menu keeps its place while it fades.
    if (!opened) return;
    if (!surface || !root.current || !card.current || !more.current) { setPlace(undefined); return; }
    const anchor: MenuAnchor = opened.by === "press"
      ? { kind: "press", card: box(card.current), x: opened.x, y: opened.y } : { kind: "button", button: box(more.current) };
    const at = menuPlacement({ width: surface.offsetWidth, height: surface.offsetHeight }, visibleArea(), anchor);
    const slot = root.current.getBoundingClientRect();
    setPlace({ left: at.left - slot.left, top: at.top - slot.top });
    const button = more.current.getBoundingClientRect();
    const [x, y] = opened.by === "press" ? [opened.x, opened.y] : [button.left + button.width / 2, button.top + button.height / 2];
    openMenu(surface, menuOrigin({ left: at.left, top: at.top, width: surface.offsetWidth, height: surface.offsetHeight }, x, y));
    if (opened.by === "keys") surface.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
    else surface.focus({ preventScroll: true });
  }, [opened]);
  useLayoutEffect(() => { if (editing) { input.current?.focus(); input.current?.select(); } }, [editing]);
  // The field grows with the name, line by line, where the title was.
  useLayoutEffect(() => {
    const field = input.current;
    if (!editing || !field) return;
    field.style.height = "auto";
    field.style.height = `${field.scrollHeight}px`;
  }, [editing, draft]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: globalThis.PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpened(undefined);
    };
    window.addEventListener("pointerdown", outside, true);
    return () => window.removeEventListener("pointerdown", outside, true);
  }, [open]);
  const close = () => {
    // Focus inside the closing menu (which goes inert) would drop to the page; it goes back to the menu's button.
    const back = opened?.by === "keys" || !!menu.current?.contains(globalThis.document.activeElement);
    setOpened(undefined);
    if (back) more.current?.focus({ preventScroll: true });
  };
  // The copy's notice sits over the foot of the screen, where a copy near the end of the list lands: it scrolls into
  // the open part of the screen.
  const showCopy = (id: string | undefined) => {
    if (!id) return;
    let frames = 20;
    const place = () => {
      const copy = globalThis.document.querySelector<HTMLElement>(`.home-card-slot[data-id="${CSS.escape(id)}"]:not([data-leaving])`);
      if (!copy) { if (--frames > 0) requestAnimationFrame(place); return; }
      const focus = globalThis.document.activeElement;
      if (!focus || focus === globalThis.document.body || root.current?.contains(focus)) copy.querySelector<HTMLElement>(".home-document")?.focus({ preventScroll: true });
      const notices = globalThis.document.querySelector<HTMLElement>(".dgn-toast-viewport")?.getBoundingClientRect();
      const bottom = notices && notices.height > 0 ? notices.top : window.innerHeight;
      const box = copy.getBoundingClientRect();
      if (box.bottom <= bottom) return;
      let scroller: HTMLElement | null = copy.parentElement;
      while (scroller && !(scroller.scrollHeight > scroller.clientHeight && /auto|scroll/.test(getComputedStyle(scroller).overflowY))) scroller = scroller.parentElement;
      const by = { top: box.bottom - bottom + box.height / 4, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" as const : "smooth" as const };
      if (scroller) scroller.scrollBy(by); else window.scrollBy(by);
    };
    requestAnimationFrame(place);
  };
  const startRename = () => {
    setOpened(undefined); setDraft(document.title); editingNow.current = true; setEditing(true);
  };
  const finishRename = (save: boolean) => {
    if (!editingNow.current) return;
    editingNow.current = false; setEditing(false);
    if (save) void rename(actions, document, draft, toast);
  };
  // A drag that started here must not also open the speech.
  const dragStarted = () => { suppressClick.current = true; setOpened(undefined); };
  const down = (event: PointerEvent<HTMLButtonElement>) => {
    suppressClick.current = false;
    if (editing || !card.current) return;
    if (event.pointerType !== "touch") {
      if (event.button === 0) onArm(card.current, event, false, dragStarted);
      return;
    }
    stopPress();
    // Long press opens the menu; moving the finger after that turns it into a drag.
    const start = { x: event.clientX, y: event.clientY, pointerId: event.pointerId };
    press.current = { ...start, timer: setTimeout(() => {
      press.current = undefined; suppressClick.current = true; openingTouch.current = true;
      setOpened({ by: "press", x: start.x, y: start.y });
      if (card.current) onArm(card.current, { pointerId: start.pointerId, clientX: start.x, clientY: start.y }, true, dragStarted);
    }, 500) };
  };
  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const start = press.current;
    if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10) stopPress();
  };
  const activate = () => {
    if (suppressClick.current) { suppressClick.current = false; return; }
    if (!hash || editing) return;
    if (card.current) markOpening(card.current);
    window.location.hash = hash;
  };
  const count = document.tabs.length + document.pendingTabIDs.length;
  const item = (work: () => void, keep = false) => () => {
    if (openingTouch.current) return;
    if (!keep) close();
    work();
  };
  const toggle = (event: MouseEvent<HTMLButtonElement>) => {
    if (open) close();
    else setOpened({ by: event.detail === 0 ? "keys" : "pointer" });
  };
  return <li ref={root} className="home-card-slot" data-id={document.id} data-menu-open={drawn || undefined} data-dragging={dragging || undefined} data-editing={editing || undefined}>
    <button ref={card} type="button" className="home-document home-page" aria-disabled={!hash || undefined}
      aria-label={document.title} onClick={activate} onPointerDown={down} onPointerMove={move}
      onPointerUp={stopPress} onPointerCancel={stopPress} onPointerLeave={stopPress}
      onContextMenu={event => { if (suppressClick.current || press.current) event.preventDefault(); }}>
      <span className="home-document-title" title={document.title}>{editing ? draft || "\u00a0" : <CopyName name={document.title} lines={2}/>}</span>
      {tab && <span className="home-document-preview" lang={tab.script.language}>{previewText(tab.script.body, document.title)}</span>}
      <span className="home-document-evidence" data-recovery={document.recoveryRequired || undefined}>
        {document.recoveryRequired ? "Needs recovery" : tab ? evidence : document.pendingTabIDs.length ? "Still arriving on this device" : null}
      </span>
      <span className="home-document-meta"><span>{count} {count === 1 ? "tab" : "tabs"}</span>
        {tab && <span>{languageNames[tab.script.language]}</span>}</span>
    </button>
    {editing && <textarea ref={input} className="home-rename" aria-label="Rename speech" value={draft} rows={1}
      onChange={event => setDraft(event.target.value.replace(/\s*\n\s*/g, " "))} onBlur={() => finishRename(true)}
      onKeyDown={event => {
        if (event.key === "Enter" || event.key === "Escape") {
          event.preventDefault(); finishRename(event.key === "Enter"); card.current?.focus();
        }
      }} />}
    <IconButton ref={more} label={`More for ${document.title}`} icon={<MoreIcon />} variant="quiet" size="small" className="home-more"
      aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuID : undefined} onClick={toggle}
      onKeyDown={event => { if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); setOpened({ by: "keys" }); } }} />
    {drawn && <div ref={menu} id={menuID} role="menu" tabIndex={-1} aria-label="Speech actions" className="glass glass--dense menu home-card-menu"
      inert={!open} style={{ ...(place && { left: place.left, top: place.top, right: "auto" }), ...(!open && { pointerEvents: "none" as const }) }}
      onPointerDown={() => { openingTouch.current = false; }}
      onBlur={event => { if (!root.current?.contains(event.relatedTarget)) setOpened(undefined); }}
      onKeyDown={event => {
        openingTouch.current = false;
        if (event.key === "Escape") { event.preventDefault(); setOpened(undefined); more.current?.focus({ preventScroll: true }); }
        else if (event.key === "Tab") close();
        else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
          event.preventDefault();
          const items = Array.from(menu.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
          const index = items.indexOf(event.target as HTMLButtonElement);
          const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
            : index < 0 ? (event.key === "ArrowDown" ? 0 : items.length - 1)
            : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
          items[next]?.focus();
        }
      }}>
      <button type="button" role="menuitem" tabIndex={-1} onClick={item(startRename, true)}>Rename</button>
      <button type="button" role="menuitem" tabIndex={-1} onClick={item(() => void duplicate(actions, document, toast).then(showCopy))}>Duplicate</button>
      <button type="button" role="menuitem" tabIndex={-1} disabled={index === 0} onClick={item(() => onMove(-1))}>Move earlier</button>
      <button type="button" role="menuitem" tabIndex={-1} disabled={index === cards - 1} onClick={item(() => onMove(1))}>Move later</button>
      <button type="button" role="menuitem" tabIndex={-1} onClick={item(() => void archive(actions, document, toast))}>Archive</button>
      <div role="separator" className="menu-separator" />
      <button type="button" role="menuitem" tabIndex={-1} data-destructive="" onClick={item(() => void remove(actions, document, toast))}>Delete</button>
    </div>}
  </li>;
}
