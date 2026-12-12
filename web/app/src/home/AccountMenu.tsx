// Home's account circle, as in the workspace (plan 4.9): the signed-in account's letter or a person, opening a menu
// with Sign in to sync (only where Drive sync is set up) and Settings, which holds the colour scheme.
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { accountInitial, googleClientID, useAccount } from "../data/account.ts";
import { AccountIcon, SettingsIcon, SyncIcon } from "../icons/Icons.tsx";
import { motionPreferences } from "../motion/preferences.ts";
import { createGlassMorph, type GlassMorph } from "../workspace/glassMorph.ts";

export function AccountMenu() {
  const account = useAccount(googleClientID ? { clientID: googleClientID } : undefined);
  const [open, setOpen] = useState(false);
  const isOpen = useRef(false);
  const root = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null), menu = useRef<HTMLDivElement>(null);
  const morph = useRef<GlassMorph>(undefined);
  const initial = accountInitial(account.email);

  // The button opens into its menu as one piece of glass, as the workspace's account menu does (glassMorph.ts).
  useLayoutEffect(() => {
    const surface = menu.current!, circle = button.current!, host = root.current!;
    surface.hidden = true; surface.inert = true;
    const glass = createGlassMorph({ button: circle, panel: surface, host });
    morph.current = glass;
    return () => { glass.dispose(); morph.current = undefined; };
  }, []);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !root.current?.contains(event.target)) close(false); };
    window.addEventListener("pointerdown", outside, true);
    return () => window.removeEventListener("pointerdown", outside, true);
  }, [open]);

  const show = (keys: boolean) => {
    const surface = menu.current!;
    isOpen.current = true; setOpen(true);
    surface.inert = false; surface.hidden = false;
    if (!motionPreferences.reduced) morph.current?.open();
    (keys ? surface.querySelector<HTMLButtonElement>("button") : surface)?.focus({ preventScroll: true });
  };
  function close(refocus = true) {
    const surface = menu.current;
    if (!isOpen.current || !surface) return;
    isOpen.current = false; setOpen(false);
    surface.inert = true;
    if (refocus) button.current?.focus({ preventScroll: true });
    if (motionPreferences.reduced || !morph.current) surface.hidden = true;
    else morph.current.close(() => { if (!isOpen.current) surface.hidden = true; });
  }
  const go = (hash: string) => { close(false); window.location.hash = hash; };
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") { event.preventDefault(); close(); return; }
    if (event.key === "Tab") { close(false); return; }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const items = [...(menu.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
    const at = items.indexOf(document.activeElement as HTMLButtonElement), last = items.length - 1;
    const up = event.key === "ArrowUp";
    const next = event.key === "Home" ? 0 : event.key === "End" ? last : at < 0 ? (up ? last : 0) : (at + (up ? -1 : 1) + items.length) % items.length;
    items[next]?.focus();
  };

  return <div ref={root} className="home-account">
    <button ref={button} className="glass round account" id="account" data-liquid="" data-liquid-bezel="10" data-liquid-strength="11" data-liquid-frost="2"
      type="button" aria-label="Account and settings" aria-haspopup="menu" aria-expanded={!!open}
      onClick={event => open ? close() : show(event.detail === 0)}
      onKeyDown={event => { if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); if (!open) show(true); } }}>
      {initial ?? <AccountIcon />}
    </button>
    <div ref={menu} className="menu glass glass--dense home-account-menu" id="account-menu" role="menu" tabIndex={-1}
      data-liquid="" data-liquid-bezel="18" data-liquid-strength="15.4" data-liquid-frost="10"
      aria-label="Account" onKeyDown={keys} onBlur={event => { if (open && event.relatedTarget && !root.current?.contains(event.relatedTarget)) close(false); }}>
      {account.email ? <div className="menu-note" role="none">Signed in as <b>{account.email}</b></div>
        : googleClientID && <button type="button" role="menuitem" onClick={() => go("#/settings/account")}><SyncIcon />Sign in to sync</button>}
      <button type="button" role="menuitem" onClick={() => go("#/settings")}><SettingsIcon />Settings</button>
    </div>
  </div>;
}
