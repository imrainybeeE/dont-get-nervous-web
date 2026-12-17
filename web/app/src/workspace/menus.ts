// The workspace's More and account menus: open from their buttons (the account one morphs out of its button as one
// piece of glass), follow their button as the layout moves, close when it goes away, and answer the arrow keys.
import { MOTION, sampleSpring } from "../motion/spring.ts";
import type { PresenceOptions } from "../motion/presence.ts";
import type { createGlassMorph } from "./glassMorph.ts";

type Menu = HTMLElement;
type Align = "left" | "right";
type MenuInfo = { anchor: HTMLElement; align: Align; armed: boolean };

const MENU = sampleSpring(MOTION.menu);
const MENU_IN = [{ opacity: 0, transform: "translateY(-6px) scale(0.86)" }, { opacity: 1, offset: .3 }, { opacity: 1, transform: "none" }];
const MENU_OUT = [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "scale(0.92)" }];
/** How close a menu may come to the window's edge. */
const INSET = 12;
const focusable = "button, a[href], input, select, textarea, [tabindex]:not([tabindex='-1'])";

interface MenusOptions {
  app: HTMLElement;
  /** Where a menu whose button is in the sidebar sends focus when the sidebar closes under it. */
  sidebar: HTMLElement;
  sidebarToggle: () => HTMLElement;
  accountMorph: ReturnType<typeof createGlassMorph>;
  reduced: () => boolean;
  changeMenu(id: string | undefined): void;
  /** A menu item was chosen (its data-act), after its menu closed. */
  onPick(act: string | undefined): void;
  present(element: HTMLElement, show: boolean, options: PresenceOptions): unknown;
  later(run: () => void, ms?: number): unknown;
  listen<K extends keyof HTMLElementEventMap>(target: EventTarget, type: K, callback: (event: HTMLElementEventMap[K]) => void): void;
}

const closest = <T extends HTMLElement = HTMLElement>(target: EventTarget | null, selector: string) =>
  target instanceof Element ? target.closest<T>(selector) : null;

export function installMenus({ app, sidebar, sidebarToggle, accountMorph, reduced, changeMenu, onPick, present, later, listen }: MenusOptions) {
  let openMenu: Menu | null = null;
  const menuInfo = new Map<Menu, MenuInfo>();
  const morphFor = (menu: Menu) => menu.id === "account-menu" && !reduced() ? accountMorph : undefined;

  // Measure the menu while visible before deriving its transform origin.
  function show(menu: Menu, anchor: HTMLElement, align: Align, { keyboard = false } = {}) {
    if (openMenu && openMenu !== menu) hide(openMenu);
    const wasHidden = menu.hidden;
    menu.hidden = false; menu.inert = false; menuInfo.set(menu, { armed: false, align, anchor });
    const r = anchor.getBoundingClientRect(), { left } = place(menu), w = menu.offsetWidth;
    menu.hidden = wasHidden;
    menu.style.transformOrigin = `${Math.max(0, Math.min(w, r.left + r.width / 2 - left))}px top`;
    openMenu = menu; changeMenu(menu.id);
    const morph = morphFor(menu);
    if (morph) { menu.hidden = false; morph.open(); }
    else present(menu, true, { enter: MENU_IN, exit: MENU_OUT, timing: MENU });
    (keyboard ? menu.querySelector("button") : menu)?.focus({ preventScroll: true });
  }
  function place(menu: Menu) {
    const info = menuInfo.get(menu);
    if (!info) throw new Error("Menu has no anchor");
    const r = info.anchor.getBoundingClientRect(), a = app.getBoundingClientRect(), w = menu.offsetWidth, h = menu.offsetHeight;
    // A menu that morphs out of its button opens over the button's own place; others open below their button.
    const cover = !!morphFor(menu);
    const left = Math.max(INSET, Math.min(innerWidth - INSET - w, info.align === "right" ? r.right - w : r.left));
    const top = Math.max(INSET, Math.min(innerHeight - INSET - h, cover ? r.top : r.bottom + 8));
    menu.style.right = ""; menu.style.left = `${left - a.left}px`; menu.style.top = `${top - a.top}px`;
    return { left };
  }
  /** Keeps the open menu at its button, and closes it when the button goes out of reach. */
  function sync() {
    if (!openMenu) return;
    const menu = openMenu, anchor = menuInfo.get(menu)?.anchor;
    if (!anchor) return;
    const r = anchor.getBoundingClientRect();
    const gone = anchor.closest("[inert]") || !r.width || r.right <= 0 || r.left >= innerWidth || r.bottom <= 0 || r.top >= innerHeight;
    if (!gone) { place(menu); return; }
    const lost = menu.contains(document.activeElement) || document.activeElement === document.body;
    hide(menu, { refocus: false });
    const opener = sidebar.contains(anchor) ? sidebarToggle() : anchor;
    if (lost && !opener.closest("[inert]")) opener.focus({ preventScroll: true });
  }
  function hide(menu: Menu | null, { refocus = true } = {}) {
    if (!menu || menu.hidden || openMenu !== menu) return;
    const anchor = menuInfo.get(menu)?.anchor;
    openMenu = null; changeMenu(undefined);
    const inside = menu.contains(document.activeElement) || document.activeElement === document.body;
    if (refocus && inside) anchor?.focus({ preventScroll: true });
    menu.inert = true;
    const morph = morphFor(menu);
    if (morph) morph.close(() => { if (openMenu !== menu) menu.hidden = true; });
    else present(menu, false, { enter: MENU_IN, exit: MENU_OUT });
  }
  function button(btn: HTMLElement, menu: Menu, align: Align) {
    let spent = false;
    const toggle = (keyboard: boolean) => openMenu === menu ? hide(menu) : show(menu, btn, align, { keyboard });
    listen(btn, "pointerdown", e => { if (e.button > 0 || btn.closest("[inert]")) return; spent = true; e.preventDefault(); toggle(false); });
    listen(btn, "click", e => { e.stopPropagation(); if (e.detail !== 0 && spent) { spent = false; return; } spent = false; toggle(e.detail === 0); });
  }
  listen(document, "pointerdown", e => {
    if (!openMenu) return;
    const anchor = menuInfo.get(openMenu)?.anchor;
    if (!anchor || openMenu.contains(e.target as Node) || anchor.contains(e.target as Node)) return;
    hide(openMenu);
    if (!closest(e.target, focusable)) later(() => { if (document.activeElement === document.body || !document.activeElement?.closest(focusable)) anchor.focus({ preventScroll: true }); });
  });
  for (const m of app.querySelectorAll<HTMLElement>(".menu")) {
    listen(m, "keydown", e => {
      if (e.key === "Tab") { e.preventDefault(); hide(m); return; }
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
      e.preventDefault();
      const items = [...m.querySelectorAll("button")], i = items.indexOf(document.activeElement as HTMLButtonElement), last = items.length - 1;
      const up = e.key === "ArrowUp" || e.key === "End";
      const next = e.key === "Home" ? 0 : e.key === "End" ? last : i < 0 ? (up ? last : 0) : (i + (up ? -1 : 1) + items.length) % items.length;
      items[next]?.focus();
    });
    listen(m, "focusout", e => { if (openMenu === m && e.relatedTarget && !m.contains(e.relatedTarget as Node)) hide(m, { refocus: false }); });
    listen(m, "pointerdown", () => { const info = menuInfo.get(m); if (info) info.armed = true; });
    listen(m, "click", e => {
      const b = closest<HTMLButtonElement>(e.target, "button"); if (!b) return;
      if (e.detail !== 0 && !menuInfo.get(m)?.armed) return;
      hide(m);
      onPick(b.dataset.act);
    });
  }
  return {
    button, show, sync,
    isOpen: () => !!openMenu,
    /** Closes whichever menu is open. */
    hideOpen: () => hide(openMenu),
  };
}
