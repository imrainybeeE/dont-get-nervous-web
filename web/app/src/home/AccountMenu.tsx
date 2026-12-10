// Home's account circle, as in the workspace (plan 4.9): the signed-in account's letter or a person, opening a menu
// with Sign in to sync (only where Drive sync is set up) and Settings, which holds the colour scheme.
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { accountInitial, googleClientID, useAccount } from "../data/account.ts";
import { AccountIcon, SettingsIcon, SyncIcon } from "../icons/Icons.tsx";
import { menuOrigin, openMenu, useMenuExit } from "./menuMotion.ts";

export function AccountMenu() {
  const account = useAccount(googleClientID ? { clientID: googleClientID } : undefined);
  const [open, setOpen] = useState<"pointer" | "keys">();
  const root = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null), menu = useRef<HTMLDivElement>(null);
  const initial = accountInitial(account.email);

  const drawn = useMenuExit(!!open, menu);
  useLayoutEffect(() => {
    const surface = menu.current, circle = button.current;
    if (!open || !surface || !circle) return;
    const at = surface.getBoundingClientRect(), from = circle.getBoundingClientRect();
    openMenu(surface, menuOrigin(at, from.left + from.width / 2, from.top + from.height / 2));
    if (open === "keys") surface.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
    else surface.focus({ preventScroll: true });
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(undefined); };
    window.addEventListener("pointerdown", outside, true);
    return () => window.removeEventListener("pointerdown", outside, true);
  }, [open]);

  const close = (refocus = true) => { setOpen(undefined); if (refocus) button.current?.focus({ preventScroll: true }); };
  const go = (hash: string) => { setOpen(undefined); window.location.hash = hash; };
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
      onClick={event => open ? close() : setOpen(event.detail === 0 ? "keys" : "pointer")}
      onKeyDown={event => { if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); setOpen("keys"); } }}>
      {initial ?? <AccountIcon />}
    </button>
    {drawn && <div ref={menu} className="menu glass glass--dense dgn-menu-surface home-account-menu" id="account-menu" role="menu" tabIndex={-1}
      inert={!open} style={open ? undefined : { pointerEvents: "none" }}
      aria-label="Account" onKeyDown={keys} onBlur={event => { if (!root.current?.contains(event.relatedTarget)) setOpen(undefined); }}>
      {account.email ? <div className="menu-note" role="none">Signed in as <b>{account.email}</b></div>
        : googleClientID && <button type="button" role="menuitem" onClick={() => go("#/settings/account")}><SyncIcon />Sign in to sync</button>}
      <button type="button" role="menuitem" onClick={() => go("#/settings")}><SettingsIcon />Settings</button>
    </div>}
  </div>;
}
