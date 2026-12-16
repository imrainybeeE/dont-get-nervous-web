// The workspace's interaction layer, built from look-v2/js/look.js. React owns content; the frame owns geometry.
// This scope owns every listener, spring, timer and animation for one mounted workspace.
import { frame } from "../motion/frame.ts";
import { MOTION, sampleSpring } from "../motion/spring.ts";
import { motionPreferences } from "../motion/preferences.ts";
import { createPresence, EXIT } from "../motion/presence.ts";
import type { RehearsalSession } from "../../../src/Rehearsal/index.ts";
import type { ScriptSession } from "../script/ScriptView.tsx";
import { installDemoHooks, type LayoutName } from "./demoHooks.ts";
import { createGlassMorph } from "./glassMorph.ts";
import { createCoachMascot } from "./coachMascot.ts";
import { installTabDrag } from "./tabDrag.ts";
import { installEdgeSwipe } from "./edgeSwipe.ts";
import { installLogo } from "../shell/logo.ts";
import { noticeMs } from "../components/Toast.tsx";
import { messageForError } from "../data/messages.ts";
import { playSound, unlockSounds, watchTakeSounds } from "../sound/sounds.ts";
import { appearanceData } from "../data/appearance.ts";
import { reactionForTake, type TakeReaction } from "../mascot/reactions.ts";
import type { Tab, Message } from "./fixtures.ts";
import { noticeName } from "../data/shortTitle.ts";
import { durationMs } from "../motion/duration.ts";

/** One rehearsal take as the workspace drives it: real (data/liveSession.ts) or replayed in demo mode. */
/** A pace gap as the strip says it: "12 s", or past a minute "4 min 39 s". */
export function gapText(seconds: number): string {
  const whole = Math.round(seconds);
  return whole < 60 ? `${whole} s` : `${Math.floor(whole / 60)} min${whole % 60 ? ` ${whole % 60} s` : ""}`;
}

export interface RehearsalRun extends ScriptSession {
  start(callbacks: {
    onLevel(levels: number[]): void;
    onMiss(expected: string): void;
    onDone(said: number, wrong: number, take?: { id: string }, report?: { reached: number; accuracy: number; restarts: number; skips: number }, dropped?: "tooShort"): void;
    onError?(message: string, settings?: string): void;
    onConsentNeeded?(message: string): void;
    onDrill?(progress: { cleanStreak: number; needed: number; complete: boolean }): void;
    onPhase?(phase: "ready" | "listening" | "paused" | "finished"): void;
    onPace?(pace: { target: number; aheadBy: number }): void;
  }): void | Promise<void>;
  stop(): unknown;
  pause?(): Promise<void>;
  resume?(): Promise<void>;
  requestHint?(): boolean | undefined;
  jump?(index: number): void;
  setSpeechConsent?(choice: "allowed" | "onDeviceOnly"): Promise<void>;
}
/** A toast's action, such as Undo. A question can carry two (the first is the answer that goes ahead). */
export interface ToastAction { label: string; run(): void }
export type ToastActions = ToastAction | readonly ToastAction[];
export interface Rename { id: string; fresh: boolean; back?: string | undefined }
export interface LayoutTarget { side: boolean; coach: boolean; covered: boolean }
export type WorkspaceMode = "read" | "rehearse";
export type OpenMenu = "more-menu" | "account-menu" | undefined;
/** The sheets the More menu opens over the script. */
export type SheetKind = "drill" | "judge" | "takes" | "options";
const sheetKinds: readonly string[] = ["drill", "judge", "takes", "options"] satisfies SheetKind[];
export interface WorkspaceView {
  layout: LayoutTarget;
  mode: WorkspaceMode;
  openMenu: OpenMenu;
  changeLayout(target: LayoutTarget): void;
  changeMode(mode: WorkspaceMode): void;
  changeMenu(menu: OpenMenu): void;
  tabs: readonly Tab[];
  current: string;
  rename: Rename | undefined;
  changeTabs(tabs: readonly Tab[], current: string, rename?: Rename): void;
  session(session: ScriptSession | undefined): void;
  /** Sends a message to the coach; the thread and coachChanged follow. */
  sendCoach(text: string): void;
  toast(text: string, action?: ToastActions): void;
  /** Shows an earlier notice whose action still has time above the current one (for ms, or until cleared). */
  keepEarlierToast(text: string, action: ToastActions, ms: number | undefined): void;
  clearEarlierToast(): void;
  blackout(session: RehearsalSession | undefined): void;
  /** Saves typing in progress in the script editor, if any. */
  flushEdits(): Promise<void>;
  /** A new take on the open tab, or undefined when it has no script. */
  createRehearsal(tabID: string): RehearsalRun | undefined;
  /** A Blackout session on the open tab, not yet started. */
  createBlackout(tabID: string): Promise<RehearsalSession>;
  /** Slides the saved take's report up over the script; demo picks the take's library (default: the current mode). */
  /** reaction: the take just ended, and the report's buddy reacts to it. */
  showReport(takeID: string, demo?: boolean, reaction?: TakeReaction): void;
  openSheet(kind: SheetKind): void;
}
type Flag = number | boolean;
type Layout = [Flag, Flag];
type MenuInfo = {anchor: HTMLElement; align: "left" | "right"; armed: boolean};
type Menu = HTMLElement;
type Button = HTMLButtonElement;
const layouts: Record<LayoutName, Layout> = { main: [1,1], side: [1,0], sheet: [0,0], coach: [0,1] };
export function initialLayout(): LayoutTarget {
  const params = new URLSearchParams(location.search);
  const phone = matchMedia("(max-width: 700px)").matches;
  const tablet = matchMedia("(max-width: 1279px)").matches;
  const requested = params.get("layout") as LayoutName | null;
  // Laptop and iPad open the panels the student left open; a phone starts on the script. An iPad shows one at a time:
  // "both open" (the default, or a laptop session) starts it on the sidebar.
  const saved = appearanceData().getSnapshot();
  const remembered: Layout = tablet && saved.sidebarOpen && saved.coachOpen ? [1, 0] : [saved.sidebarOpen ? 1 : 0, saved.coachOpen ? 1 : 0];
  const [s, a] = requested && layouts[requested] ? layouts[requested] : phone ? layouts.sheet : remembered;
  return {side: !!s, coach: !!a, covered: phone && !!(s || a)};
}
const POP = sampleSpring(MOTION.pop), LENS = sampleSpring(MOTION.lens), MENU = sampleSpring(MOTION.menu), TOAST = sampleSpring(MOTION.toast);
const MENU_IN = [{ opacity: 0, transform: "translateY(-6px) scale(0.86)" }, { opacity: 1, offset: .3 }, { opacity: 1, transform: "none" }];
const MENU_OUT = [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "scale(0.92)" }];
const TOAST_IN = [{ opacity: 0, transform: "translateY(24px) scale(0.96)" }, { opacity: 1, offset: .35 }, { opacity: 1, transform: "none" }];
const TOAST_OUT = [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(16px) scale(0.98)" }];
const STRIP_IN = [{ opacity: 0, transform: "translateY(-8px) scale(0.92)" }, { opacity: 1, transform: "none" }];
const STRIP_OUT = [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(-6px) scale(0.96)" }];
const focusable = "button, a[href], input, select, textarea, [tabindex]:not([tabindex='-1'])";
function query<T extends HTMLElement = HTMLElement>(selector: string, root: ParentNode = document): T {
  const element = root.querySelector<T>(selector);
  if (!element) throw new Error("Missing workspace element: " + selector);
  return element;
}
function closest<T extends HTMLElement = HTMLElement>(target: EventTarget | null, selector: string) {
  return target instanceof Element ? target.closest<T>(selector) : null;
}

export function installWorkspace(view: WorkspaceView) {
  const $ = query;
  const html = document.documentElement, app = $("#app"), slab = $("#slab"), script = $("#script"), col = () => $("#col");
  const sidebar = $("#sidebar"), coach = $("#coach"), toolbar = $("#toolbar");
  const params = new URLSearchParams(location.search);
  const phone = matchMedia("(max-width: 700px)"), tablet = matchMedia("(max-width: 1279px)");
  const lifetime = new AbortController();
  const cleanup: (() => void)[] = [];
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const later = (fn: () => void, ms = 0) => {
    const id = setTimeout(() => { timers.delete(id); if (!lifetime.signal.aborted) fn(); }, ms);
    timers.add(id); return id;
  };
  const listen = <K extends keyof HTMLElementEventMap>(target: EventTarget, type: K, callback: (event: HTMLElementEventMap[K]) => void, capture = false) =>
    target.addEventListener(type, callback as EventListener, {signal: lifetime.signal, capture});
  let reduced = motionPreferences.reduced;
  const presence = createPresence<HTMLElement>({preferences: motionPreferences, readStyle: element => getComputedStyle(element), invalidate: frame.invalidate});
  const present = presence.present;
  let openMenu: Menu | null = null;
  const menuInfo = new Map<Menu, MenuInfo>();
  let run: RehearsalRun | undefined, before: Layout | undefined, ticker: ReturnType<typeof setInterval> | undefined;
  let inBlackout = false, blackoutFocus: HTMLElement | null = null;
  const blank = () => !view.tabs.find(t => t.id === view.current)?.document;
  const writeFirst = "Write your speech in this tab first.";
  /** The tab whose script and highlight are showing. */
  let shownTab = view.current;
  let held = false;
  const announcer = $("#announce");
  const announce = (text: string) => {
    announcer.textContent = "";
    const id = requestAnimationFrame(() => { if (!lifetime.signal.aborted) announcer.textContent = text; });
    cleanup.push(() => cancelAnimationFrame(id));
  };

  // The slab's edges, the toolbar lens, and the logo share the frame coordinator.
  const side = frame.spring("side", {...MOTION.panel, value: 1});
  const ai = frame.spring("ai", {...MOTION.panel, value: 1});
  const shake = frame.spring("shake", {...MOTION.shake, value: 0});
  const recede = frame.spring("recede", {...MOTION.recede, value: 0});
  const lensX = frame.spring("lensX", {...MOTION.lens, value: 0});
  const lensW = frame.spring("lensW", {...MOTION.lens, value: 40});
  const lensS = frame.spring("lensS", {...MOTION.lens, value: .7});
  const springs = [side, ai, shake, recede, lensX, lensW, lensS];
  cleanup.push(motionPreferences.subscribe(value => {
    reduced = value;
    if (!reduced) return;
    for (const s of springs) s.set(s.target, {instant: true});
    for (const a of document.getAnimations()) {
      const t = a.effect instanceof KeyframeEffect ? a.effect.target : null;
      if (t instanceof Element && !col().contains(t) && !t.closest(".bo-scene")) {
        try { a.finish(); } catch { /* an infinite animation cannot finish */ }
      }
    }
  }));
  cleanup.push(frame.on("write", () => {
    app.style.setProperty("--side", side.value.toFixed(4));
    app.style.setProperty("--ai", ai.value.toFixed(4));
    slab.style.transform = shake.value ? `translateX(${shake.value.toFixed(2)}px)` : "";
    app.style.transform = recede.value > .0005 ? `scale(${(1 - .03 * recede.value).toFixed(4)})` : "";
    if (held && side.settled && ai.settled) release();
  }));

  // Narrowing rewraps immediately, widening waits until both edges settle.
  function anchor() {
    const first = [...col().children].find((n): n is HTMLElement => n instanceof HTMLElement && !!n.offsetHeight && n.offsetTop + n.offsetHeight > script.scrollTop);
    return {first, offset: first ? first.offsetTop - script.scrollTop : 0};
  }
  function restore({first, offset}: ReturnType<typeof anchor>) { if (first?.isConnected) script.scrollTop = first.offsetTop - offset; }
  // While the slab's edges move, the text reflows live with the column, as a window does when it is resized, and the
  // paragraph being read stays where it is. Nothing is held, so there is no jump when the slide ends.
  let reading: ReturnType<typeof anchor> | null = null;
  function hold(_s: Flag, _a: Flag) { reading ??= anchor(); held = true; }
  function rehold() { if (reading) restore(reading); }
  function release() { held = false; if (reading) restore(reading); reading = null; }
  cleanup.push(frame.on("reconcile", () => { if (held && reading) restore(reading); }));
  // Opening a panel moves focus into it only from the keyboard, or on a phone where the panel covers the script.
  let pointerInput = false;
  listen(window,"pointerdown",() => { pointerInput = true; },true);
  listen(window,"touchstart",() => { pointerInput = true; },true);
  listen(window,"keydown",() => { pointerInput = false; },true);
  /** Moves focus for screen readers; after a tap or swipe it draws no ring. */
  function focusQuietly(element: HTMLElement | null | undefined) {
    if (!element) return;
    if (pointerInput) { element.dataset.quietFocus = ""; element.addEventListener("blur", () => { delete element.dataset.quietFocus; }, {once: true}); }
    element.focus({preventScroll: true});
  }
  function setLayout(s: Flag, a: Flag, {instant = false, focus = false} = {}) {
    s = s ? 1 : 0; a = a ? 1 : 0;
    const wasSide = side.target, wasAi = ai.target;
    if (!instant && !reduced && (wasSide !== s || wasAi !== a)) hold(s, a);
    side.set(s, {instant: instant || reduced}); ai.set(a, {instant: instant || reduced});
    // Calm and reduced motion: the layout changes in place, and a panel that opens fades in.
    if (reduced && !instant) {
      const fade = {duration: durationMs(getComputedStyle(html), "--duration-fade"), easing: "linear"};
      if (s && !wasSide) sidebar.animate([{opacity: 0}, {opacity: 1}], fade);
      if (a && !wasAi) coach.animate([{opacity: 0}, {opacity: 1}], fade);
    }
    const f = document.activeElement, lost = !f || f === document.body;
    const fromSide = !s && wasSide && (sidebar.contains(f) || (focus && lost));
    const fromAi = !a && wasAi && (coach.contains(f) || (focus && lost));
    view.changeLayout({side: !!s, coach: !!a, covered: !!(phone.matches && (s || a))});
    // The student's own opening and closing is remembered (not rehearsal's, and not a phone's sliding panels).
    if (focus && !phone.matches && app.dataset.mode !== "rehearse") appearanceData().update({sidebarOpen: !!s, coachOpen: !!a});
    const into = focus && (!pointerInput || phone.matches);
    if (into && s && !wasSide) { focusQuietly(sidebar.querySelector<HTMLElement>('[aria-current="page"]') || sidebar.querySelector("button")); return; }
    // An opened coach shows its latest: the last reply, an offer waiting for an answer, or a problem.
    const log = $("#thread");
    if (a && !wasAi) log.scrollTop = log.scrollHeight;
    if (into && a && !wasAi) { focusQuietly(log); return; }
    if (fromSide || fromAi) focusQuietly($(fromSide ? "#toggle-sidebar" : "#toggle-coach"));
    syncMenu();
  }
  function fit(s: Flag, a: Flag): Layout { return (phone.matches || tablet.matches) && s && a ? [0, 1] : [s, a]; }
  const open = {side: () => side.target === 1, ai: () => ai.target === 1};
  // ⌘. shows the main sheet only; pressed again, it brings back the panels it hid, like ⌘\ and ⌘J.
  let beforeMainOnly: Layout | undefined;
  function mainOnly() {
    if (!open.side() && !open.ai() && beforeMainOnly) { setLayout(...beforeMainOnly, {focus:true}); beforeMainOnly = undefined; return; }
    beforeMainOnly = open.side() || open.ai() ? [open.side() ? 1 : 0, open.ai() ? 1 : 0] : undefined;
    setLayout(0,0,{focus:true});
  }
  const toggleSide = () => setLayout(...(open.side() ? [0, open.ai()] as Layout : fit(1, phone.matches || tablet.matches ? 0 : open.ai())), {focus:true});
  const toggleCoach = () => setLayout(...(open.ai() ? [open.side(), 0] : [phone.matches || tablet.matches ? 0 : open.side(), 1]) as Layout, {focus:true});
  listen($("#toggle-sidebar"), "click", toggleSide);
  listen($("#toggle-coach"), "click", toggleCoach);
  cleanup.push(installEdgeSwipe({
    root: app, sidebar, coach,
    isSideOpen: open.side, isCoachOpen: open.ai,
    openSide: () => { if (!open.side()) toggleSide(); },
    openCoach: () => { if (!open.ai()) toggleCoach(); },
    closeSide: () => { if (open.side()) toggleSide(); },
    closeCoach: () => { if (open.ai()) toggleCoach(); },
    anywhere: () => phone.matches,
    locked: () => !!run || inBlackout,
  }));
  listen(slab, "click", e => {
    if (phone.matches && (open.side() || open.ai()) && !closest(e.target, "button, a, input")) setLayout(0, 0, {focus:true});
  }, true);

  // Three toolbar lens states: press, mouse hover and off.
  const lens = $(".press-lens", toolbar);
  cleanup.push(frame.on("write", () => {
    lens.style.setProperty("--px", `${lensX.value.toFixed(2)}px`);
    lens.style.setProperty("--pw", `${lensW.value.toFixed(2)}px`);
    lens.style.setProperty("--ps", lensS.value.toFixed(4));
  }));
  const LENS_STATE = {press: [1.08, 1], hover: [1, .55], off: [.7, 0]} as const;
  function lensTo(seg: HTMLElement, mode: keyof typeof LENS_STATE) {
    const [scale, alpha] = LENS_STATE[mode];
    const hidden = parseFloat(getComputedStyle(lens).opacity) < .05;
    const jump = reduced || (mode !== "off" && hidden);
    lensX.set(seg.offsetLeft, {instant:jump}); lensW.set(seg.offsetWidth, {instant:jump});
    if (mode !== "off" && hidden) lensS.set(mode === "hover" ? .92 : .7, {instant:true});
    lensS.set(scale, {instant:reduced}); lens.style.setProperty("--po", String(alpha));
  }
  let pressing: Button | null = null, origin: Button | null = null, hovering: Button | null = null, swallowUntil = 0, byKey = false;
  const usable = (seg: Button | null): seg is Button => !!seg && toolbar.contains(seg) && !seg.disabled && !seg.inert && !seg.closest("[inert]") && getComputedStyle(seg).opacity !== "0";
  listen(toolbar, "pointerdown", e => {
    const seg = closest<Button>(e.target, ".seg"); if (!usable(seg) || e.button > 0) return;
    if (seg.hasPointerCapture?.(e.pointerId)) seg.releasePointerCapture(e.pointerId);
    origin = pressing = seg; byKey = false; seg.dataset.down = ""; lensTo(seg, "press");
  });
  listen(toolbar, "pointermove", e => {
    if (!pressing) {
      if (e.pointerType !== "mouse") return;
      const seg = closest<Button>(e.target, ".seg"), next = usable(seg) ? seg : null;
      if (next === hovering) return;
      if (next) lensTo(next, "hover"); else if (hovering) lensTo(hovering, "off");
      hovering = next; return;
    }
    const seg = closest<Button>(document.elementFromPoint(e.clientX, e.clientY), ".seg");
    if (seg && seg !== pressing && usable(seg)) { delete pressing.dataset.down; pressing = seg; seg.dataset.down = ""; lensTo(seg, "press"); }
  });
  function unpress() {
    if (!pressing) return;
    delete pressing.dataset.down;
    if (hovering && usable(hovering)) lensTo(hovering, "hover"); else lensTo(pressing, "off");
    pressing = null; origin = null;
  }
  listen(toolbar, "pointerup", e => {
    const over = closest<Button>(document.elementFromPoint(e.clientX, e.clientY), ".seg");
    if (pressing && origin && pressing !== origin && over === pressing) {
      const target = pressing; swallowUntil = performance.now() + 500; unpress();
      target.dispatchEvent(new MouseEvent("click", {bubbles:true, cancelable:true, detail:1}));
    } else unpress();
  });
  listen(document, "click", e => { if (e.isTrusted && performance.now() < swallowUntil) { swallowUntil = 0; e.stopPropagation(); e.preventDefault(); } }, true);
  listen(toolbar, "pointercancel", unpress);
  listen(toolbar, "pointerleave", () => { const was = pressing || hovering; hovering = null; unpress(); if (was) lensTo(was,"off"); });
  listen(toolbar, "focusout", e => { if (byKey && !pressing?.contains(e.relatedTarget as Node | null)) unpress(); });
  listen(toolbar, "keydown", e => {
    const seg = closest<Button>(e.target, ".seg");
    if (seg && (e.key === " " || e.key === "Enter") && !e.repeat) { pressing = seg; byKey = true; seg.dataset.down = ""; lensTo(seg,"press"); }
  });
  listen(document, "keyup", e => { if (e.key === " " || e.key === "Enter") unpress(); });

  // Sidebar tabs are React keyed records; keep the glass lens at the selected row.
  const tabs = $("#tabs"), tabLens = $(".lens", tabs);
  const currentTab = () => tabs.querySelector<Button>('[aria-current="page"]');
  const tabById = (id: string) => [...tabs.querySelectorAll<Button>(".tab")].find(t => t.dataset.id === id);
  function placeLens(stretchFrom?: number) {
    const cur = currentTab(); if (!cur || !cur.parentElement) return;
    const to = cur.parentElement.offsetTop;
    tabLens.style.setProperty("--lt", `${to}px`);
    tabLens.style.setProperty("--lh", `${cur.offsetHeight}px`);
    if (stretchFrom == null || reduced || stretchFrom === to) return;
    const d = Math.min(3, Math.abs(to - stretchFrom) / 42);
    tabLens.style.transformOrigin = to > stretchFrom ? "50% 0%" : "50% 100%";
    tabLens.animate([{transform:"scale(1)"}, {transform:`scale(${1-.03*d}, ${1+.16*d})`,offset:.4}, {transform:"scale(1)"}], {duration:440,easing:"cubic-bezier(0.3, 0, 0.2, 1)",composite:"add"});
  }
  let nextId = 1, finishingRename = false;
  function showScript() {
    shownTab = view.current;
    script.scrollTop = 0;
    if (!reduced) col().animate([{opacity:0,transform:"translateY(6px)"},{opacity:1,transform:"none"}], {duration:220,easing:"cubic-bezier(.2,.8,.2,1)"});
  }
  function selectTab(btn: Button, {stay = false} = {}) {
    const was = currentTab(), id = btn.dataset.id;
    if (was === btn || !id) return;
    const from = was?.parentElement?.offsetTop;
    if (run) stopRehearsal();
    view.changeTabs(view.tabs, id); placeLens(from); showScript();
    if (phone.matches && !stay) setLayout(0,0,{focus:true});
  }
  function focusRename(id: string) {
    const input = tabById(id)?.querySelector("input");
    input?.focus({preventScroll:true}); input?.select();
  }
  function rename(tab: Button) {
    const id = tab.dataset.id;
    if (!id || view.rename?.id === id) return;
    view.changeTabs(view.tabs,view.current,{id,fresh:false});
    focusRename(id);
  }
  function finishRename(keep: boolean, input: HTMLInputElement) {
    const editing = view.rename;
    if (!editing || finishingRename) return;
    finishingRename = true;
    const name = input.value.trim(), old = view.tabs.find(t => t.id === editing.id);
    if (!keep && editing.fresh) {
      const back = editing.back ?? view.tabs.find(t => t.id !== editing.id)?.id ?? "main";
      view.changeTabs(view.tabs.filter(t => t.id !== editing.id), back);
      placeLens(); showScript(); tabById(back)?.focus({preventScroll:true});
    } else {
      const next = keep && name && old ? view.tabs.map(t => t.id === editing.id ? {...t, name, ...(t.script ? {script:{...t.script,title:name}} : {})} : t) : view.tabs;
      view.changeTabs(next,view.current);
      if (keep && !name && old && !editing.fresh) toast(`A tab needs a name, so it's still “${noticeName(old.name)}”.`);
      // A new tab, just named, is empty: typing goes straight into its script.
      const field = editing.fresh && keep ? $<HTMLElement>("#script").querySelector<HTMLElement>(".script-editor-field") : null;
      const tab = tabById(editing.id);
      if (field) field.focus({preventScroll:true});
      else if (tab && !tab.closest("[inert]")) tab.focus({preventScroll:true});
    }
    finishingRename = false;
  }
  listen(tabs,"click",e => { const t = closest<Button>(e.target,".tab"); if (t && !t.querySelector("input")) selectTab(t); });
  listen(tabs,"dblclick",e => { const t = closest<Button>(e.target,".tab"); if (t) rename(t); });
  listen(tabs,"keydown",e => {
    if (e.target instanceof HTMLInputElement && view.rename) {
      if (e.key === "Enter" || e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finishRename(e.key === "Enter",e.target); }
      return;
    }
    const t = closest<Button>(e.target,".tab"); if (t && e.key === "F2") { e.preventDefault(); rename(t); }
  });
  listen(tabs,"focusout",e => { if (e.target instanceof HTMLInputElement && view.rename) finishRename(true,e.target); });
  // Drag a tab (or Alt+Up/Down) to reorder; the workspace saves the order.
  cleanup.push(installTabDrag({
    list: tabs,
    locked: () => !!view.rename || !!run,
    onMove(from, to, byKeyboard) {
      const next = [...view.tabs];
      const [moved] = next.splice(from, 1);
      if (!moved) return;
      next.splice(to, 0, moved);
      view.changeTabs(next, view.current);
      placeLens();
      announce(`Moved “${moved.name}” to position ${to + 1} of ${next.length}`);
      if (byKeyboard) requestAnimationFrame(() => tabById(moved.id)?.focus({preventScroll:true}));
    },
  }));
  listen($("#add-tab"),"click",() => {
    if (run) stopRehearsal();
    const back = view.current, from = currentTab()?.parentElement?.offsetTop, id = "new-" + nextId++;
    view.changeTabs([...view.tabs,{id,name:"Untitled tab"}],id,{id,fresh:true,back});
    const row = tabById(id)?.parentElement;
    if (!reduced) row?.animate([{opacity:0,transform:"translateY(-6px)"},{opacity:1,transform:"none"}],POP);
    placeLens(from); showScript(); focusRename(id);
  });
  listen($("#close-sidebar"),"click",() => setLayout(0,open.ai(),{focus:true}));
  listen($("#close-coach"),"click",() => setLayout(open.side(),0,{focus:true}));

  // The account slides away beneath the slab as the logo expands.
  const logo = $("#logo"), sbTop = $("#sb-top"), account = $("#account");
  // The account button opens into its menu as one piece of glass (iOS 26); other menus grow from their button.
  const accountMorph = createGlassMorph({button: account, panel: $("#account-menu"), host: app});
  cleanup.push(() => accountMorph.dispose());
  const morphFor = (menu: Menu) => menu.id === "account-menu" && !reduced ? accountMorph : undefined;
  // The account slides away under the open logo; opened by keyboard focus, it stays reachable so Tab moves on to it.
  const logoControl = installLogo({logo, host: sbTop, reduced: () => reduced, onChange: (on, byFocus) => { account.inert = on && !byFocus; syncMenu(); }});
  cleanup.push(() => logoControl.dispose());
  const setLogo = logoControl.set;

  // Measure the menu while visible before deriving its transform origin.
  const INSET = 12;
  function showMenu(menu: Menu, anchor: HTMLElement, align: MenuInfo["align"], {keyboard = false} = {}) {
    if (openMenu && openMenu !== menu) hideMenu(openMenu);
    const wasHidden = menu.hidden;
    menu.hidden = false; menu.inert = false; menuInfo.set(menu,{armed:false,align,anchor});
    const r = anchor.getBoundingClientRect(), {left} = placeMenu(menu), w = menu.offsetWidth;
    menu.hidden = wasHidden;
    menu.style.transformOrigin = `${Math.max(0,Math.min(w,r.left + r.width/2 - left))}px top`;
    openMenu = menu; view.changeMenu(menu.id as OpenMenu);
    const morph = morphFor(menu);
    if (morph) { menu.hidden = false; morph.open(); }
    else present(menu,true,{enter:MENU_IN,exit:MENU_OUT,timing:MENU});
    (keyboard ? menu.querySelector("button") : menu)?.focus({preventScroll:true});
  }
  function placeMenu(menu: Menu) {
    const info = menuInfo.get(menu);
    if (!info) throw new Error("Menu has no anchor");
    const r = info.anchor.getBoundingClientRect(), a = app.getBoundingClientRect(), w = menu.offsetWidth, h = menu.offsetHeight;
    // A menu that morphs out of its button opens over the button's own place; others open below their button.
    const cover = !!morphFor(menu);
    const left = Math.max(INSET,Math.min(innerWidth-INSET-w,info.align === "right" ? r.right-w : r.left));
    const top = Math.max(INSET,Math.min(innerHeight-INSET-h,cover ? r.top : r.bottom+8));
    menu.style.right = ""; menu.style.left = `${left-a.left}px`; menu.style.top = `${top-a.top}px`;
    return {left};
  }
  function syncMenu() {
    if (!openMenu) return;
    const menu = openMenu, anchor = menuInfo.get(menu)?.anchor;
    if (!anchor) return;
    const r = anchor.getBoundingClientRect();
    const gone = anchor.closest("[inert]") || !r.width || r.right <= 0 || r.left >= innerWidth || r.bottom <= 0 || r.top >= innerHeight;
    if (!gone) { placeMenu(menu); return; }
    const lost = menu.contains(document.activeElement) || document.activeElement === document.body;
    hideMenu(menu,{refocus:false});
    const opener = sidebar.contains(anchor) ? $("#toggle-sidebar") : anchor;
    if (lost && !opener.closest("[inert]")) opener.focus({preventScroll:true});
  }
  cleanup.push(frame.on("reconcile",syncMenu));
  function hideMenu(menu: Menu | null, {refocus = true} = {}) {
    if (!menu || menu.hidden || openMenu !== menu) return;
    const anchor = menuInfo.get(menu)?.anchor;
    openMenu = null; view.changeMenu(undefined);
    const inside = menu.contains(document.activeElement) || document.activeElement === document.body;
    if (refocus && inside) anchor?.focus({preventScroll:true});
    menu.inert = true;
    const morph = morphFor(menu);
    if (morph) morph.close(() => { if (openMenu !== menu) menu.hidden = true; });
    else present(menu,false,{enter:MENU_IN,exit:MENU_OUT});
  }
  function menuButton(btn: HTMLElement, menu: Menu, align: MenuInfo["align"]) {
    let spent = false;
    const toggle = (keyboard: boolean) => openMenu === menu ? hideMenu(menu) : showMenu(menu,btn,align,{keyboard});
    listen(btn,"pointerdown",e => { if (e.button > 0 || btn.closest("[inert]")) return; spent = true; e.preventDefault(); toggle(false); });
    listen(btn,"click",e => { e.stopPropagation(); if (e.detail !== 0 && spent) { spent = false; return; } spent = false; toggle(e.detail === 0); });
  }
  menuButton($("#more"),$("#more-menu"),"right");
  menuButton(account,$("#account-menu"),"left");
  listen(document,"pointerdown",e => {
    if (!openMenu) return;
    const anchor = menuInfo.get(openMenu)?.anchor;
    if (!anchor || openMenu.contains(e.target as Node) || anchor.contains(e.target as Node)) return;
    hideMenu(openMenu);
    if (!closest(e.target,focusable)) later(() => { if (document.activeElement === document.body || !document.activeElement?.closest(focusable)) anchor.focus({preventScroll:true}); });
  });
  for (const m of app.querySelectorAll<HTMLElement>(".menu")) {
    listen(m,"keydown",e => {
      if (e.key === "Tab") { e.preventDefault(); hideMenu(m); return; }
      if (!["ArrowDown","ArrowUp","Home","End"].includes(e.key)) return;
      e.preventDefault();
      const items = [...m.querySelectorAll("button")], i = items.indexOf(document.activeElement as Button), last = items.length-1;
      const up = e.key === "ArrowUp" || e.key === "End";
      const next = e.key === "Home" ? 0 : e.key === "End" ? last : i < 0 ? (up ? last : 0) : (i + (up ? -1 : 1) + items.length) % items.length;
      items[next]?.focus();
    });
    listen(m,"focusout",e => { if (openMenu === m && e.relatedTarget && !m.contains(e.relatedTarget as Node)) hideMenu(m,{refocus:false}); });
    listen(m,"pointerdown",() => { const info = menuInfo.get(m); if (info) info.armed = true; });
    listen(m,"click",e => {
      const b = closest<Button>(e.target,"button"); if (!b) return;
      if (e.detail !== 0 && !menuInfo.get(m)?.armed) return;
      hideMenu(m);
      if (b.dataset.act === "rename") { renameCurrent(); return; }
      if (b.dataset.act === "delete") { deleteCurrent(); return; }
      if (b.dataset.act === "settings") { window.location.hash = "#/settings"; return; }
      if (b.dataset.act === "sign-in") { window.location.hash = "#/settings/account"; return; }
      if (blank() && (b.dataset.act === "drill" || b.dataset.act === "judge")) { toast(writeFirst); return; }
      if (b.dataset.act && sheetKinds.includes(b.dataset.act)) view.openSheet(b.dataset.act as SheetKind);
    });
  }
  function deleteCurrent() {
    if (view.tabs.length < 2) { toast("A speech needs at least one tab. Delete the whole speech from Home."); return; }
    if (run) stopRehearsal();
    const index = view.tabs.findIndex(t => t.id === view.current);
    const next = view.tabs.filter(t => t.id !== view.current);
    const neighbour = next[Math.min(Math.max(index, 0), next.length - 1)]?.id ?? next[0]!.id;
    const from = currentTab()?.parentElement?.offsetTop;
    view.changeTabs(next, neighbour);
    placeLens(from); showScript();
    // The tab now in its place takes focus, as a deleted card's neighbour does on Home, not the More menu it came from.
    requestAnimationFrame(() => { if (open.side()) sidebar.querySelector<HTMLElement>('[aria-current="page"]')?.focus({preventScroll:true}); });
  }
  function renameCurrent() {
    const tab = currentTab(); if (!tab) return;
    if (!open.side()) setLayout(...fit(1,phone.matches || tablet.matches ? 0 : open.ai()));
    rename(tab);
  }
  const toastEl = $("#toast");
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  // leaving: its action was pressed or it was dismissed, so a pointer still over it no longer holds it.
  let toastHeld = false, toastLeft = 0, toastLeaving = false;
  const hideToast = (ms: number) => {
    clearTimeout(toastTimer);
    toastTimer = later(() => present(toastEl,false,{enter:TOAST_IN,exit:TOAST_OUT,exitTiming:{duration:200,easing:EXIT.easing}}),ms);
  };
  /** stay: a question the take waits on, shown until it is answered or the take ends. */
  let current: { text: string; action: ToastActions | undefined; endsAt: number; stay: boolean } | undefined;
  function toast(text: string, action?: ToastActions, {stay = false} = {}) {
    // A notice whose Undo (or question) still has time moves up instead of being replaced.
    const now = performance.now();
    if (current?.action && !toastEl.hidden && (current.stay || toastHeld || current.endsAt - now > 600))
      view.keepEarlierToast(current.text, current.action, current.stay ? undefined : Math.max(3000, current.endsAt - now));
    view.toast(text, action);
    present(toastEl,true,{enter:TOAST_IN,exit:TOAST_OUT,timing:TOAST});
    toastLeft = noticeMs(!!action);
    toastLeaving = false;
    current = { text, action, endsAt: now + toastLeft, stay };
    if (toastHeld || stay) clearTimeout(toastTimer); else hideToast(toastLeft);
  }
  /** The take a question was waiting on has ended: put the question away. */
  function dropQuestion() {
    view.clearEarlierToast();
    if (current?.stay && !toastEl.hidden) { current = undefined; hideToast(0); }
  }
  // A toast stays while the pointer or focus is on it (its Undo can't run out under a hand), then gets its full time again.
  const holdToast = (held: boolean) => {
    if (held === toastHeld || (held && toastLeaving)) return;
    toastHeld = held;
    if (held) clearTimeout(toastTimer); else hideToast(toastLeft);
  };
  listen(toastEl,"pointerenter",() => holdToast(true));
  listen(toastEl,"pointerleave",() => holdToast(toastEl.contains(document.activeElement)));
  listen(toastEl,"focusin",() => holdToast(true));
  listen(toastEl,"focusout",e => holdToast(e.relatedTarget instanceof Node && toastEl.contains(e.relatedTarget) || toastEl.matches(":hover")));
  // Its action button goes away when pressed, which doesn't reliably blur it: the toast leaves soon after, and focus
  // that had nowhere left to be goes back to the speech.
  listen(toastEl,"click",e => {
    const dismissed = !!closest(e.target,".toast-dismiss");
    if (dismissed || closest(e.target,".toast-action")) {
      toastHeld = false; toastLeaving = true; current = undefined; toastLeft = dismissed ? 0 : 300; hideToast(toastLeft);
      later(refocus, toastLeft + 50);
    }
  });
  /** Focus with nowhere to be (its button removed) goes to the open tab in the sidebar, or else the script. */
  function refocus() {
    const f = document.activeElement;
    if (f && f !== document.body && f.isConnected && !toastEl.contains(f)) return;
    const tab = open.side() ? sidebar.querySelector<HTMLElement>('[aria-current="page"]') : null;
    if (tab) { tab.focus({preventScroll:true}); return; }
    const script = $("#script");
    script.tabIndex = -1;
    script.addEventListener("blur", () => script.removeAttribute("tabindex"), {once: true});
    script.focus({preventScroll:true});
  }

  // Coach messages come from the stored thread and are rendered by React; this animates, announces and moves the buddy.
  const thread = $("#thread"), composer = $<HTMLFormElement>("#composer"), input = $<HTMLInputElement>("input",composer);
  const mascot = createCoachMascot(coach, announce);
  cleanup.push(() => mascot.destroy());
  let coachBusy = false;
  let shownMessages = -1;
  function composerState() {
    if (coachBusy || mascot.state === "speaking") return;
    mascot.setState(document.activeElement === input && input.value.trim() ? "listening" : "idle");
  }
  listen(input, "input", composerState);
  listen(input, "focus", composerState);
  listen(input, "blur", composerState);
  let coachProblem: string | undefined;
  let coachOffers = 0;
  function reveal(role: Message["role"], text: string) {
    thread.scrollTo({top:thread.scrollHeight,behavior:reduced?"auto":"smooth"});
    const last = [...thread.querySelectorAll<HTMLElement>(".said-me, .said-coach")].at(-1);
    if (!reduced) {
      const css = getComputedStyle(thread);
      const duration = durationMs(css, "--duration-spring-pop");
      last?.animate([{opacity:0,transform:role === "me" ? "translateY(12px)" : "translateY(6px)"},{opacity:1,transform:"none"}],
        {duration, easing: css.getPropertyValue("--ease-spring-pop").trim()});
    }
    if (role === "coach" && !open.ai()) announce(`Coach: ${text}`);
  }
  /** The thread changed: a message was added, a reply is streaming, or the turn ended or failed. */
  function coachChanged({count, last, sending, streaming, failed, problem, offers}: {count: number; last?: {role: Message["role"]; text: string} | undefined; sending: boolean; streaming: boolean; failed: boolean; problem?: string | undefined; offers: number}) {
    if (shownMessages >= 0 && count > shownMessages && last) reveal(last.role, last.text);
    else if (streaming) thread.scrollTo({top:thread.scrollHeight});
    // A new offer (an edit, again after Undo, or a drill) or a new problem waits at the end of the thread: show it.
    else if (offers > coachOffers || (problem && problem !== coachProblem)) thread.scrollTo({top:thread.scrollHeight});
    coachOffers = offers;
    // The open thread is a live region itself; a closed panel needs a new problem read out like a reply, including AI
    // that is off on this device, which isn't a failure (no error face) but still needs the student's answer.
    // A failed reply also leaves a notice, read out like any other, with the way back to the coach.
    if (problem && problem !== coachProblem && !open.ai()) {
      if (failed && !sending) later(() => toast(problem, {label: "Open coach", run: () => { if (!open.ai()) toggleCoach(); }}));
      else announce(`Coach: ${problem}`);
    }
    // The buddy can still be queuing its "thinking" announcement for the next frame; clear it after that.
    if (coachBusy && !sending) {
      const id = requestAnimationFrame(() => { if (announcer.textContent === "Coach is thinking") announcer.textContent = ""; });
      cleanup.push(() => cancelAnimationFrame(id));
    }
    coachProblem = problem;
    shownMessages = count;
    coachBusy = sending;
    if (failed && !sending) mascot.setState("error");
    else if (sending) mascot.setState(streaming ? "speaking" : "thinking");
    else { if (mascot.state !== "listening") mascot.setState("idle"); composerState(); }
  }
  /** Streamed reply text arrived (its length in characters). */
  function coachSpoke(chars: number) { mascot.speak(Math.min(1, 0.25 + chars / 60)); }
  listen(composer,"submit",e => {
    e.preventDefault();
    const text = input.value.trim(); if (!text || coachBusy) return;
    input.value = "";
    coachBusy = true;
    mascot.setState("thinking");
    view.sendCoach(text);
  });

  // Rehearse: preserve the panel targets and wait for the toolbar to narrow.
  const strip = $("#listening"), stripWord = $(".ls-word", strip), clock = $(".time",strip), bars = [...strip.querySelectorAll<HTMLElement>(".meter i")];
  const rehearseBtn = $<Button>("#rehearse");
  /** Pending edits are saved first, so a take never runs on stale text. */
  let stopSounds: (() => void) | undefined;
  function startRehearsal() {
    if (run || inBlackout) return;
    unlockSounds(); // still inside the click or key press that started it
    void view.flushEdits().then(() => requestAnimationFrame(() => { if (!lifetime.signal.aborted) beginRehearsal(); }));
  }
  function beginRehearsal() {
    const document = view.tabs.find(t => t.id === view.current)?.document;
    if (run || inBlackout) return;
    if (blank() || !document) { toast(writeFirst); return; }
    before = [open.side(),open.ai()]; hideMenu(openMenu);
    view.changeMode("rehearse");
    setLayout(0,0);
    const token = view.createRehearsal(view.current);
    if (!token) return;
    run = token; view.session(token);
    stopSounds?.(); stopSounds = watchTakeSounds(token);
    stripText = "Starting";
    stripWord.textContent = stripText;
    live = false;
    let failed = false;
    if (held) rehold();
    enterStrip(token);
    script.scrollTo({top:0,behavior:reduced?"auto":"smooth"});
    secs = 0; target_ = undefined; paceEl.hidden = true; paceEl.textContent = ""; delete paceEl.dataset.behind;
    clock.textContent = "0:00"; setPaused(false);
    clearInterval(ticker);
    later(() => {
      if (run !== token) return;
      void token.start({
        onLevel: levels => levels.forEach((l,i) => bars[i]?.style.setProperty("--lv",l.toFixed(2))),
        onMiss: word => { if (!reduced && appearanceData().getSnapshot().screenShake) shake.set(0,{velocity:-110}); if (word) announce(`Missed: ${word}`); },
        // Called once the take is saved, whether it ended by itself or by Stop.
        onDone: (said,wrong,take,report,dropped) => {
          // A take that failed has already said why; "nothing was heard" would hide it.
          if (!take && !failed) toast(dropped === "tooShort" ? "That take was too short to keep."
            : said + wrong ? `You said ${said} of ${said+wrong} words` : "Nothing was heard, so that take wasn't kept.");
          // The saved take's report says how far the student got and how often they restarted or skipped.
          // Only a kept take gets a reaction: a refusal or an empty take isn't a stumble.
          const reaction = take ? reactionForTake(report ?? {reached: 1, accuracy: said + wrong ? said / (said + wrong) : 0, restarts: 0, skips: 0}) : undefined;
          if (reaction) mascot.react(reaction);
          if (reaction === "clean") playSound("done");
          // A take that ended by itself gets a beat for the panels and the buddy; after Stop, the report follows the press.
          const endedByItself = run === token;
          later(() => {
            if (run === token) stopRehearsal(true);
            if (take && !lifetime.signal.aborted) view.showReport(take.id, undefined, reaction);
          }, endedByItself ? 900 : 200);
        },
        onError: (message, settings) => {
          failed = true;
          toast(message, settings ? {label: "Open settings", run: () => { window.location.hash = settings; }} : {label: "Try again", run: () => startRehearsal()});
          if (run === token) stopRehearsal(true);
        },
        // Asked once per device; nothing goes online without the yes. A no is remembered too (Settings changes it).
        onConsentNeeded: () => {
          if (run !== token) return;
          stripText = "Waiting for your answer";
          if (!paused) stripWord.textContent = stripText;
          toast("This browser can only recognise speech online, which may send your voice to Apple or Google. Allow it?", [
            {label: "Allow", run: () => { dropQuestion(); stripText = "Starting"; stripWord.textContent = stripText; void token.setSpeechConsent?.("allowed"); }},
            {label: "Don't allow", run: () => { dropQuestion(); void token.setSpeechConsent?.("onDeviceOnly"); }},
          ], {stay: true});
        },
        onDrill: ({cleanStreak, needed, complete}) => {
          stripText = complete ? "Done: clean every time" : `${cleanStreak} of ${needed} clean in a row`;
          if (complete) playSound("done");
          if (!paused) stripWord.textContent = stripText;
          announce(stripText);
        },
        // The clock and the "Listening" label wait for the microphone to be live.
        onPhase: phase => {
          if (run !== token) return;
          if (phase === "listening" && !live) {
            live = true;
            stripText = token.focus ? "Drill: say the part" : "Listening";
            if (!paused) stripWord.textContent = stripText;
            startTicker();
          }
          setPaused(phase === "paused");
        },
        onPace: ({target, aheadBy}) => {
          if (run !== token) return;
          target_ = target;
          paceEl.hidden = false;
          paceEl.textContent = Math.abs(aheadBy) < 2 ? "On pace" : `${gapText(Math.abs(aheadBy))} ${aheadBy > 0 ? "ahead" : "behind"}`;
          if (aheadBy <= -2) paceEl.dataset.behind = ""; else delete paceEl.dataset.behind;
          showClock();
        },
      });
    },reduced ? 0 : 420);
  }
  // Pause turns the microphone off without ending the take: the clock stops and Space or the strip's button resumes.
  const pauseBtn = $<Button>("#pause");
  let secs = 0, paused = false, live = false, stripText = "Listening", target_: number | undefined;
  const paceEl = $(".ls-pace", strip);
  const mmss = (s: number) => `${Math.floor(s/60)}:${String(Math.round(s)%60).padStart(2,"0")}`;
  /** The elapsed time, and the target for a timed run ("0:42 of 2:00"). */
  function showClock() {
    clock.textContent = mmss(secs);
    if (!target_) return;
    const of = document.createElement("span");
    of.className = "ls-target"; of.textContent = ` of ${mmss(target_)}`;
    clock.append(of);
  }
  function startTicker() {
    clearInterval(ticker);
    ticker = setInterval(() => { secs++; showClock(); },1000);
  }
  function setPaused(on: boolean) {
    if (paused === on) return;
    paused = on;
    strip.classList.toggle("paused", on);
    stripWord.textContent = on ? "Paused" : stripText;
    pauseBtn.setAttribute("aria-label", on ? "Resume" : "Pause");
    pauseBtn.title = on ? "Resume (Space)" : "Pause (Space)";
    if (on) pauseBtn.dataset.paused = ""; else delete pauseBtn.dataset.paused;
    if (on) { clearInterval(ticker); bars.forEach(bar => bar.style.setProperty("--lv","0")); } else if (run && live) startTicker();
  }
  // H when the next word is already on screen: the strip says so for a moment, so the key doesn't seem unheard.
  function nothingToHint(note = "The next word is already showing") {
    announce(note);
    stripWord.textContent = note;
    later(() => { if (stripWord.textContent === note) stripWord.textContent = paused ? "Paused" : stripText; }, 1600);
  }
  function togglePause() {
    if (!run?.pause || !run.resume) return;
    void (paused ? run.resume() : run.pause());
  }
  listen(pauseBtn,"click",togglePause);
  // During a take Space pauses and resumes, and must never press whatever button has focus (Stop, for one).
  const spaceDuringTake = (e: KeyboardEvent) => {
    if (!run || e.key !== " " || inBlackout) return;
    const target = e.target instanceof HTMLElement ? e.target : null;
    if (target?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target?.tagName ?? "")) return;
    e.preventDefault(); e.stopPropagation();
    if (e.type === "keydown" && !e.repeat) togglePause();
  };
  listen(document,"keydown",spaceDuringTake,true);
  listen(document,"keyup",spaceDuringTake,true);
  function enterStrip(token: RehearsalRun) {
    const show = () => { if (run === token && !lifetime.signal.aborted) present(strip,true,{enter:STRIP_IN,exit:STRIP_OUT}); };
    strip.hidden = false; const s = strip.getBoundingClientRect(); strip.hidden = true;
    const bar = toolbar.getBoundingClientRect();
    if (reduced || s.right+8 <= bar.left || s.bottom <= bar.top || s.top >= bar.bottom) { show(); return; }
    void Promise.all(toolbar.getAnimations({subtree:true}).map(a => a.finished.catch(() => {}))).then(show);
  }
  function stopRehearsal(keep = false) {
    if (!run) return;
    // A kept take leaves its marked words on the script; one that heard nothing would only leave every word grey.
    keep &&= run.tokens.some(token => token.status.kind !== "pending");
    run.stop(); run = undefined; clearInterval(ticker); setPaused(false);
    dropQuestion();
    stopSounds?.(); stopSounds = undefined;
    present(strip,false,{enter:STRIP_IN,exit:STRIP_OUT,exitTiming:{duration:160,easing:"ease-in"}});
    view.changeMode("read");
    if (!keep) view.session(undefined);
    if (before) setLayout(...(phone.matches ? [0,0] as Layout : fit(...before)));
    if (toolbar.contains(document.activeElement) || document.activeElement === document.body) rehearseBtn.focus({preventScroll:true});
  }
  listen(rehearseBtn,"click",() => run ? stopRehearsal() : startRehearsal());

  // Round 5: close the menu and restore its opener BEFORE saving Blackout focus.
  function blackout() {
    if (inBlackout || run) return;
    unlockSounds();
    void view.flushEdits().then(() => requestAnimationFrame(() => { if (!lifetime.signal.aborted) beginBlackout(); }));
  }
  function beginBlackout() {
    const documentModel = view.tabs.find(t => t.id === view.current)?.document;
    if (inBlackout || run) return;
    if (blank() || !documentModel) { toast(writeFirst); return; }
    inBlackout = true; hideMenu(openMenu);
    blackoutFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    recede.set(1,{instant:reduced});
    view.createBlackout(view.current).then(session => {
      if (inBlackout && !lifetime.signal.aborted) view.blackout(session);
    }, (error: unknown) => {
      recoverBlackout(); inBlackout = false;
      blackoutFocus?.focus({preventScroll:true}); blackoutFocus = null;
      const message = messageForError(error);
      toast(`Blackout couldn't start. ${message.fix}`);
    });
  }
  function recoverBlackout() { recede.set(0,{instant:reduced}); }
  function leaveBlackout() {
    if (!inBlackout) return;
    recoverBlackout(); view.blackout(undefined);
    inBlackout = false;
    blackoutFocus?.focus({preventScroll:true}); blackoutFocus = null;
  }
  listen($("#blackout"),"click",blackout);

  // Shortcuts follow the same guards as their buttons.
  listen(document,"keydown",e => {
    if (inBlackout) return;
    const target = e.target instanceof HTMLElement ? e.target : null;
    if (e.key === "Escape") {
      if (openMenu) { hideMenu(openMenu); return; }
      if (run) { stopRehearsal(); return; }
      if (open.side() && sidebar.contains(target)) { setLayout(0,open.ai(),{focus:true}); return; }
      if (open.ai() && coach.contains(target)) { setLayout(open.side(),0,{focus:true}); return; }
      if (phone.matches && (open.side() || open.ai())) setLayout(0,0,{focus:true});
      return;
    }
    if (e.metaKey || e.ctrlKey) {
      if (!["\\","j","J","."].includes(e.key)) return;
      e.preventDefault(); if (run) return;
      if (e.key === "\\") toggleSide(); else if (e.key === ".") mainOnly(); else toggleCoach();
      return;
    }
    if (target?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target?.tagName ?? "") || e.altKey || e.repeat || e.isComposing) return;
    // The take report covers the script; it has its own Rehearse again.
    if (app.querySelector(".report-sheet:not([inert]), .slab-sheet:not([inert])")) return;
    if ((e.key === "h" || e.key === "H") && run) {
      if (paused) nothingToHint("Hints come back when you resume");
      else if (run.requestHint?.() === false) nothingToHint();
      return;
    }
    if (e.key === "r" || e.key === "R") run ? stopRehearsal() : startRehearsal();
    if ((e.key === "b" || e.key === "B") && !run) blackout();
  });
  const relayout = () => {
    if (run) return;
    if (phone.matches) setLayout(0,0,{instant:true});
    else if (tablet.matches) setLayout(...fit(open.side() && !open.ai(), open.ai()),{instant:true});
    else { const back = initialLayout(); setLayout(back.side ? 1 : 0, back.coach ? 1 : 0, {instant:true}); }   // what the student left open
    placeLens();
  };
  listen(phone,"change",relayout); listen(tablet,"change",relayout);
  listen(window,"resize",() => { placeLens(); if (held) rehold(); });

  const start = initialLayout();
  setLayout(start.side,start.coach,{instant:true});
  placeLens(); frame.flush();
  if (params.get("scroll")) {
    const id = requestAnimationFrame(() => { script.scrollTop = Number(params.get("scroll")); });
    cleanup.push(() => cancelAnimationFrame(id));
  }
  cleanup.push(installDemoHooks({
    layout: name => setLayout(...(layouts[name] || layouts.main)),
    rehearse: startRehearsal, blackout, logo:setLogo,
    menu: () => showMenu($("#more-menu"),$("#more"),"right"),
    send: (text = "How do I stop rushing the ending?") => { input.value = text; composer.requestSubmit(); },
    press: selector => { const s = $(selector); s.dataset.down = ""; lensTo(s,"press"); later(() => { delete s.dataset.down; lensTo(s,"off"); },220); },
    toast: text => toast(text),
  }));
  return {
    leaveBlackout, recoverBlackout, toast, coachChanged, coachSpoke, rehearse: startRehearsal, blackout, refocus,
    /** On a phone the open coach covers the script; it steps aside for what opens there. */
    uncoverScript() { if (phone.matches && open.ai()) toggleCoach(); },
    focusThread() { focusQuietly(thread); },
    /** The tabs or the open tab changed without a tap here (Back or Forward, another device, a refused change):
     *  follow them as a tap would. */
    followTab() {
      if (shownTab === view.current) { placeLens(); return; }
      const from = parseFloat(tabLens.style.getPropertyValue("--lt"));
      if (run) stopRehearsal();
      placeLens(Number.isFinite(from) ? from : undefined); showScript();
    },
    /** A word tapped during a take: carry on from there. */
    jump: (index: number) => { if (run && !paused) run.jump?.(index); },
    dispose() {
      lifetime.abort(); run?.stop(); clearInterval(ticker); stopSounds?.();
      for (const timer of timers) clearTimeout(timer);
      for (const dispose of cleanup) dispose();
      for (const spring of springs) spring.dispose();
      presence.dispose();
      for (const animation of app.getAnimations({subtree:true})) animation.cancel();
    },
  };
}
