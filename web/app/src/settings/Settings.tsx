import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ComponentType, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { motionPreferences } from "../motion/preferences.ts";
import { FADE } from "../motion/presence.ts";
import { sampleSpring } from "../motion/spring.ts";
import { ToastProvider } from "../components/Toast.tsx";
import { googleClientID } from "../data/account.ts";
import { ArchiveIcon, BackIcon, ChatIcon, CloseIcon, ForwardIcon, MicIcon, NewScriptIcon, PaletteIcon, SyncIcon, WaveIcon } from "../icons/Icons.tsx";
import { SectionValue } from "./SectionValue.tsx";
import { Appearance } from "./Appearance.tsx";
import { AISettings } from "./AISettings.tsx";
import { Account } from "./Account.tsx";
import { NewScripts } from "./NewScripts.tsx";
import { Recordings } from "./Recordings.tsx";
import { Rehearsal } from "./Rehearsal.tsx";
import { closeSettings, sectionFromHash, sections, settingFromHash, showSection, useHash, type SectionID } from "./navigation.ts";
import "./settings.css";

const phone = "(max-width: 700px)";
function subscribePhone(listener: () => void) {
  const query = matchMedia(phone);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}
const usePhone = () => useSyncExternalStore(subscribePhone, () => matchMedia(phone).matches, () => false);
const screens: Record<SectionID, ComponentType> = {
  appearance: Appearance, rehearsal: Rehearsal, ai: AISettings, "new-scripts": NewScripts, recordings: Recordings, account: Account,
};
const icons: Record<SectionID, ComponentType> = {
  appearance: PaletteIcon, rehearsal: MicIcon, ai: ChatIcon, "new-scripts": NewScriptIcon, recordings: WaveIcon, account: googleClientID ? SyncIcon : ArchiveIcon,
};

// Settings' own spring (stiffness 360, damping 36): the slab travels the whole width, so the panel spring's
// critically damped tail would creep for half a second.
const SLIDE = sampleSpring({ k: 360, c: 36 });
const playing = (el: Element) => el.getAnimations().some(animation => animation.playState === "running");

interface LayerProps {
  /** False while Settings slides away; it stays drawn until onClosed. */
  open?: boolean;
  /** An app screen is under Settings, so it slides in over it rather than simply being there. */
  over?: boolean;
  /** What had focus when Settings opened; it gets focus back on close. */
  opener?: RefObject<Element | null>;
  onClosed?(): void;
}

function SettingsScreen({ open: routed = true, over = false, opener, onClosed }: LayerProps) {
  const onPhone = usePhone();
  // Close and Escape start the slide at once; Back, which closing uses, lands a few frames later.
  const [leaving, setLeaving] = useState(false);
  if (!routed && leaving) setLeaving(false);
  const open = routed && !leaving;
  const close = () => { setLeaving(true); closeSettings(); };
  const hash = useHash();
  // While sliding away the route is already elsewhere: keep showing the section that was open.
  const lastSection = useRef<SectionID | undefined>(undefined);
  if (open) lastSection.current = sectionFromHash(hash);
  const requested = open ? sectionFromHash(hash) : lastSection.current;
  // A phone opens on the list of sections; wider screens show the list beside Appearance.
  const shown = requested ?? (onPhone ? undefined : "appearance");
  const label = sections.find(section => section.id === shown)?.label;
  const Screen = shown && screens[shown];
  const layer = useRef<HTMLElement>(null), backdrop = useRef<HTMLDivElement>(null), slab = useRef<HTMLDivElement>(null);
  const entered = useRef(false);
  const closed = useRef(onClosed);
  closed.current = onClosed;

  useLayoutEffect(() => {
    const root = layer.current, shade = backdrop.current, panel = slab.current;
    if (!root || !shade || !panel) return;
    const first = !entered.current;
    entered.current = true;
    if (open && !root.contains(document.activeElement)) panel.focus({ preventScroll: true });
    if (first && open && !over) return;
    // A change of mind mid-slide reverses from where the panel is drawn.
    const style = getComputedStyle(panel), from = playing(panel) ? style.transform : undefined;
    const fromOpacity = playing(shade) ? getComputedStyle(shade).opacity : undefined;
    for (const el of [root, shade, panel]) el.getAnimations().forEach(animation => animation.cancel());
    const away = `translateX(${window.innerWidth - panel.offsetLeft}px)`;
    let last: Animation;
    if (motionPreferences.reduced) {
      last = root.animate([{ opacity: open ? 0 : 1 }, { opacity: open ? 1 : 0 }], { ...FADE, fill: open ? "none" : "forwards" });
    } else {
      const timing: KeyframeAnimationOptions = { ...SLIDE, fill: open ? "none" : "forwards" };
      shade.animate([{ opacity: fromOpacity ?? (open ? 0 : 1) }, { opacity: open ? 1 : 0 }], timing);
      last = panel.animate([{ transform: from ?? (open ? away : "none") }, { transform: open ? "none" : away }], timing);
    }
    if (!open) last.finished.then(() => closed.current?.(), () => undefined);
  }, [open, over]);
  // A link to one setting scrolls it into view and puts focus on its control.
  const setting = open ? settingFromHash(hash) : undefined;
  const scroll = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const view = scroll.current, target = setting && view?.querySelector<HTMLElement>(`[data-setting="${CSS.escape(setting)}"]`);
    if (!view || !target) return;
    // A setting tucked in a closed disclosure (an AI's key and model) is opened first.
    const tucked = target.closest("details");
    if (tucked && !tucked.open) tucked.open = true;
    // A setting near the top of its section brings the section's heading into view with it, so the page still says
    // where the student is.
    const section = target.closest("section");
    const anchor = section && target.getBoundingClientRect().top - section.getBoundingClientRect().top < view.clientHeight / 2 ? section : target;
    view.scrollTop += anchor.getBoundingClientRect().top - view.getBoundingClientRect().top - parseFloat(getComputedStyle(view.firstElementChild!).paddingTop);
    // Its own control, not one of a setting nested in it; in a choice, the chosen option.
    const own = (selector: string) => [...target.querySelectorAll<HTMLElement>(selector)].find(element => element.closest("[data-setting]") === target);
    const control = own("input:checked, [role=radio][aria-checked=true], [aria-pressed=true]")
      ?? own("input:not([type=file]), button, select, textarea, a[href]") ?? target;
    control.focus({ preventScroll: true });
    // Focus from code shows no ring by itself; the student needs to see where the link landed.
    control.dataset.settingFocus = "";
    control.addEventListener("blur", () => { delete control.dataset.settingFocus; }, { once: true });
  }, [setting, shown]);
  // On a phone the list and a section replace each other, so the control that had focus goes: opening a section puts
  // focus on its way back; going back puts it on the row of the section just left.
  const left = useRef<SectionID | undefined>(undefined);
  useLayoutEffect(() => {
    const was = left.current;
    left.current = shown;
    if (!onPhone || !open || was === shown) return;
    // Focus already on something still shown (a setting a link landed on) stays; the tapped row, now hidden, or the
    // slab itself (Safari focuses no tapped link) doesn't count.
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body && active !== slab.current && active.isConnected && active.getClientRects().length > 0) return;
    const target = shown ? slab.current?.querySelector<HTMLElement>(".settings-back")
      : slab.current?.querySelector<HTMLElement>(`.settings-nav a[href="#/settings/${was}"]`);
    target?.focus({ preventScroll: true });
  }, [shown, onPhone, open]);
  // Focus goes back once the screen underneath is live again, which is when the route has left Settings.
  useLayoutEffect(() => {
    if (routed) return;
    const back = opener?.current;
    const target = back instanceof HTMLElement && back.isConnected && back !== document.body && !back.closest("[inert]")
      ? back : document.querySelector<HTMLElement>(".route-under #account");
    target?.focus({ preventScroll: true });
  }, [routed, opener]);

  // Keys pressed in Settings stay in Settings: the screen underneath listens on the document for its shortcuts.
  // With focus nowhere (on the page itself), a key brings focus back here instead of reaching that screen.
  useEffect(() => {
    if (!open) return;
    const stray = (event: KeyboardEvent) => {
      if (event.target !== document.body && event.target !== document.documentElement) return;
      event.stopImmediatePropagation();
      if (event.type === "keydown" && event.key === "Escape" && !document.querySelector("dialog[open]")) { event.preventDefault(); close(); }
      else slab.current?.focus({ preventScroll: true });
    };
    window.addEventListener("keydown", stray, true);
    window.addEventListener("keyup", stray, true);
    return () => { window.removeEventListener("keydown", stray, true); window.removeEventListener("keyup", stray, true); };
  }, [open]);
  const keys = (event: ReactKeyboardEvent) => {
    event.stopPropagation();
    if (event.type !== "keydown" || event.key !== "Escape" || event.defaultPrevented || !open || document.querySelector("dialog[open]")) return;
    event.preventDefault();
    close();
  };

  return <main ref={layer} className="settings-desk" inert={!open} onKeyDown={keys} onKeyUp={keys}>
    <div ref={backdrop} className="settings-backdrop" />
    <div ref={slab} className="settings-slab" tabIndex={-1}>
      <header className="settings-topbar">
        <div className="settings-breadcrumb">
          {onPhone && shown
            ? <button type="button" className="settings-back" onClick={() => showSection()}><BackIcon/>Settings</button>
            : <span>Settings</span>}
          {label && <><span aria-hidden="true">/</span><h1>{label}</h1></>}
        </div>
        <button type="button" className="glass round" aria-label="Close settings" onClick={close}><CloseIcon/></button>
      </header>
      <div className="settings-body" data-shown={shown ?? "list"}>
        <nav className="settings-nav" aria-label="Settings">
          {sections.map(section => { const Icon = icons[section.id]; return <a key={section.id} href={`#/settings/${section.id}`} aria-current={section.id === shown ? "page" : undefined}
            onClick={event => { event.preventDefault(); showSection(section.id); }}>
            <span className="settings-nav-icon"><Icon/></span>
            <span className="settings-nav-label">{section.label}</span>
            {/* A phone opens on this list: each row says how that section is set, so the list is a summary too. */}
            {onPhone && !shown && <><SectionValue id={section.id}/><span className="settings-nav-chevron"><ForwardIcon/></span></>}
          </a>; })}
        </nav>
        {Screen && <div ref={scroll} className="settings-scroll" key={shown}>
          <div className="settings-content"><Screen/></div>
        </div>}
      </div>
    </div>
  </main>;
}
/** Settings, over the app: it slides in from the right over the screen it was opened from and slides away
 * again; with Calm or reduced motion it fades. */
export function Settings(props: LayerProps) {
  return <ToastProvider><SettingsScreen {...props}/></ToastProvider>;
}
