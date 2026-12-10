// The workspace: the slab's two edges on springs (sidebar left, coach right), the glass controls, and the
// Blackout word motion. Everything that moves the slab goes through the frame coordinator, so the WebGL slab and
// the DOM present the same frame.
import { frame } from "./frame.js";
import { startLiquidGlass, refreshLiquidGlass } from "./liquid-glass.js";
import { prepareScript, resetScript, playRehearsal } from "./rehearse.js";
import { openBlackout } from "./blackout-scene.js";

const $ = (s) => document.querySelector(s);
const html = document.documentElement, app = $("#app"), slab = $("#slab"), script = $("#script"), col = $("#col");
const sidebar = $("#sidebar"), coach = $("#coach"), toolbar = $("#toolbar");
const params = new URLSearchParams(location.search);
const motionQuery = matchMedia("(prefers-reduced-motion: reduce)");
let reduced = motionQuery.matches;
motionQuery.addEventListener("change", (e) => { reduced = e.matches; if (reduced) settleAll(); });
const phone = matchMedia("(max-width: 700px)"), tablet = matchMedia("(max-width: 1279px)");
/* ---------- Motion: springs S(response, dampingRatio) → k = (2π/response)², c = 4π·dampingRatio/response (mass 1)
   (.smooth is S(.5, 1), .snappy S(.5, .85)). Rehearsal and Blackout keep their own motion. ---------- */
const S = (response, ratio) => ({ k: (2 * Math.PI / response) ** 2, c: 4 * Math.PI * ratio / response });
const MOTION = {
  panel: S(.38, 1),    // sidebar, coach and the slab's edges: an iPad column, no overshoot
  lens: S(.30, .85),   // the toolbar lens, on press and hover: the Liquid Glass tab-bar lens
  logo: S(.28, .92),
  menu: S(.32, .88),   // grows from its button
  toast: S(.30, .9),
  pop: S(.30, .8),     // a glyph springing back, a new row
};
// The same spring as a CSS easing, for one-shot Web Animations and transitions.
const curve = ({ k, c }) => { let x = 0, v = 0, t = 0; const out = []; while (t < 2) { for (let i = 0; i < 10; i++) { v += (-k * (x - 1) - c * v) / 600; x += v / 600; t += 1 / 600; } out.push(x.toFixed(4)); if (Math.abs(x - 1) < .001 && Math.abs(v) < .02) break; } out[out.length - 1] = "1"; return { easing: `linear(0, ${out.join(", ")})`, duration: Math.round(t * 1000) }; };
const POP = curve(MOTION.pop), LENS = curve(MOTION.lens), MENU = curve(MOTION.menu), TOAST = curve(MOTION.toast);
html.style.setProperty("--spring-lens", LENS.easing); html.style.setProperty("--lens-ms", `${LENS.duration}ms`);
html.style.setProperty("--spring-pop", POP.easing); html.style.setProperty("--pop-ms", `${POP.duration}ms`);
const FADE = { duration: 100, easing: "linear" };
const EXIT = { duration: 180, easing: "cubic-bezier(.4, 0, 1, 1)" };
let openMenu = null; // the one open menu, if any (setLayout checks it from the first frame)
const announcer = $("#announce");
const announce = (text) => { announcer.textContent = ""; requestAnimationFrame(() => { announcer.textContent = text; }); };

/* ---------- One owner per surface: a new show/hide cancels the old one and starts from what is on screen ---------- */
function present(el, show, { enter, exit, timing = LENS, exitTiming = EXIT }) {
  const gen = (el._gen = (el._gen || 0) + 1);
  const prev = el._anim;
  let from = null;
  const moving = prev && prev.playState === "running";
  if (show && !el.hidden && !moving) return;
  if (moving) { const cs = getComputedStyle(el); from = { opacity: cs.opacity, transform: cs.transform }; }
  prev?.cancel(); el._anim = null;
  if (show) el.hidden = false;
  else if (el.hidden) return;
  const done = () => { if (el._gen === gen) { el._anim = null; if (!show) el.hidden = true; } };
  const set = show ? enter : exit;
  const frames = reduced ? [{ opacity: from?.opacity ?? (show ? 0 : 1) }, { opacity: show ? 1 : 0 }] : from ? [from, set.at(-1)] : set;
  const anim = el.animate(frames, reduced ? FADE : show ? timing : exitTiming);
  el._anim = anim;
  anim.finished.then(done, () => {});
}

// Reduce Motion switched on mid-flight: every spring and UI animation lands where it was going, at once.
function settleAll() {
  for (const s of [side, ai, shake, recede, lensX, lensW, lensS, logoSpring]) s.set(s.target, { instant: true });
  for (const a of document.getAnimations()) { const t = a.effect?.target; if (t instanceof Element && !col.contains(t) && !t.closest(".bo-scene")) a.finish(); }
}

/* ---------- The slab's edges ---------- */
const side = frame.spring("side", { ...MOTION.panel, value: 1 });
const ai = frame.spring("ai", { ...MOTION.panel, value: 1 });
const shake = frame.spring("shake", { k: 900, c: 17, value: 0 });
const recede = frame.spring("recede", { k: 260, c: 32, value: 0 });
let held = null; // the column's width is pinned while the slab's edges move, so text never crosses an edge
frame.on("write", () => {
  app.style.setProperty("--side", side.value.toFixed(4));
  app.style.setProperty("--ai", ai.value.toFixed(4));
  slab.style.transform = shake.value ? `translateX(${shake.value.toFixed(2)}px)` : "";
  app.style.transform = recede.value > 0.0005 ? `scale(${(1 - 0.03 * recede.value).toFixed(4)})` : "";
  if (held && side.settled && ai.settled) release();
});
// The reading position: the first block in view and how far below the top it sits.
function anchor() {
  const first = [...col.children].find((n) => n.offsetHeight && n.offsetTop + n.offsetHeight > script.scrollTop);
  return { first, offset: first ? first.offsetTop - script.scrollTop : 0 };
}
const restore = ({ first, offset }) => { if (first?.isConnected) script.scrollTop = first.offsetTop - offset; };
// Column width the layout (s, a) would give, measured by laying it out once and putting the edges back.
function columnWidthAt(s, a) {
  const was = [app.style.getPropertyValue("--side"), app.style.getPropertyValue("--ai"), col.style.width];
  app.style.setProperty("--side", s); app.style.setProperty("--ai", a); col.style.width = "";
  const w = col.getBoundingClientRect().width;
  app.style.setProperty("--side", was[0]); app.style.setProperty("--ai", was[1]); col.style.width = was[2];
  return w;
}
// Narrowing: rewrap once, now, to the final width. Widening: keep the lines until the slab settles.
function hold(s, a) {
  const now = col.getBoundingClientRect().width, next = columnWidthAt(s, a);
  const width = Math.min(now, next);
  if (Math.abs(width - now) < 0.5 && Math.abs(next - now) < 0.5) return;
  const at = anchor();
  held = { width };
  col.style.width = `${width}px`;
  restore(at);
}
// A resize mid-transition changes both widths: pin again to the narrower one, keeping the reading position.
function rehold() {
  const at = anchor();
  col.style.width = "";
  const width = Math.min(columnWidthAt(side.value, ai.value), columnWidthAt(side.target, ai.target));
  col.style.width = `${width}px`;
  restore(at);
}
function release() {
  held = null;
  const at = anchor();
  col.style.width = "";
  restore(at);
}
function setLayout(s, a, { instant = false, focus = false } = {}) {
  s = s ? 1 : 0; a = a ? 1 : 0;
  const wasSide = side.target, wasAi = ai.target;
  if (!instant && !reduced && (wasSide !== s || wasAi !== a)) hold(s, a);
  side.set(s, { instant: instant || reduced });
  ai.set(a, { instant: instant || reduced });
  const f = document.activeElement, lost = !f || f === document.body;
  const fromSide = !s && wasSide && (sidebar.contains(f) || (focus && lost)), fromAi = !a && wasAi && (coach.contains(f) || (focus && lost));
  sidebar.inert = !s; coach.inert = !a;
  // On a phone an open panel pushes the slab aside: its controls are out of reach until it comes back.
  const covered = !!(phone.matches && (s || a));
  toolbar.inert = covered; script.inert = covered;
  $("#toggle-sidebar").setAttribute("aria-expanded", String(!!s));
  $("#toggle-coach").setAttribute("aria-expanded", String(!!a));
  // Focus follows the panel that opened; a panel that closes with focus inside hands it back to its opener.
  if (focus && s && !wasSide) return (sidebar.querySelector('[aria-current="page"]') || sidebar.querySelector("button"))?.focus({ preventScroll: true });
  if (focus && a && !wasAi) return $("#thread").focus({ preventScroll: true });
  if (fromSide || fromAi) $(fromSide ? "#toggle-sidebar" : "#toggle-coach").focus({ preventScroll: true });
  syncMenu();
}
// One rule for which panels may be open together at a width: phone one at most (none on load), tablet one at most.
function fit(s, a) {
  if (phone.matches) return s && a ? [0, 1] : [s, a];
  if (tablet.matches) return s && a ? [0, 1] : [s, a];
  return [s, a];
}
const open = { side: () => side.target === 1, ai: () => ai.target === 1 };
const toggleSide = () => setLayout(...(open.side() ? [0, open.ai()] : fit(1, phone.matches || tablet.matches ? 0 : open.ai())), { focus: true });
const toggleCoach = () => setLayout(...(open.ai() ? [open.side(), 0] : [phone.matches || tablet.matches ? 0 : open.side(), 1]), { focus: true });
const layouts = { main: [1, 1], side: [1, 0], sheet: [0, 0], coach: [0, 1] };
const start = params.get("layout");
if (start && layouts[start]) setLayout(...layouts[start], { instant: true });
else if (phone.matches) setLayout(0, 0, { instant: true });
else if (tablet.matches) setLayout(1, 0, { instant: true });
else setLayout(1, 1, { instant: true });
$("#toggle-sidebar").addEventListener("click", toggleSide);
$("#toggle-coach").addEventListener("click", toggleCoach);
slab.addEventListener("click", (e) => { if (phone.matches && (open.side() || open.ai()) && !e.target.closest("button, a, input")) setLayout(0, 0, { focus: true }); }, true);

/* ---------- Glass press lens: swells under the finger and follows it across the toolbar, on the shared springs ---------- */
const lens = toolbar.querySelector(".press-lens");
const lensX = frame.spring("lensX", { ...MOTION.lens, value: 0 }), lensW = frame.spring("lensW", { ...MOTION.lens, value: 40 });
const lensS = frame.spring("lensS", { ...MOTION.lens, value: 0.7 });
frame.on("write", () => {
  lens.style.setProperty("--px", `${lensX.value.toFixed(2)}px`);
  lens.style.setProperty("--pw", `${lensW.value.toFixed(2)}px`);
  lens.style.setProperty("--ps", lensS.value.toFixed(4));
});
// Three states. Press: full glass, swelled. Hover (mouse only): a quiet platter that follows the pointer between
// buttons, as on iPadOS and macOS 26 glass clusters. Off: it shrinks away where it was.
const LENS_STATE = { press: [1.08, 1], hover: [1, 0.55], off: [0.7, 0] };
function lensTo(seg, mode) {
  const [scale, alpha] = LENS_STATE[mode];
  const hidden = parseFloat(getComputedStyle(lens).opacity) < 0.05;
  const jump = reduced || (mode !== "off" && hidden); // appear in place; once visible, always travel
  lensX.set(seg.offsetLeft, { instant: jump }); lensW.set(seg.offsetWidth, { instant: jump });
  if (mode !== "off" && hidden) lensS.set(mode === "hover" ? 0.92 : 0.7, { instant: true });
  lensS.set(scale, { instant: reduced });
  lens.style.setProperty("--po", alpha);
}
let pressing = null, origin = null, swallowUntil = 0, hovering = null, byKey = false;
const usable = (seg) => seg && toolbar.contains(seg) && !seg.disabled && !seg.inert && !seg.closest("[inert]") && getComputedStyle(seg).opacity !== "0";
toolbar.addEventListener("pointerdown", (e) => {
  const seg = e.target.closest(".seg"); if (!usable(seg) || e.button > 0) return;
  // Touch captures to the first button; let go of it so the finger can slide along the bar.
  if (seg.hasPointerCapture?.(e.pointerId)) seg.releasePointerCapture(e.pointerId);
  origin = pressing = seg; byKey = false; seg.dataset.down = ""; lensTo(seg, "press");
});
toolbar.addEventListener("pointermove", (e) => {
  if (!pressing) {
    if (e.pointerType !== "mouse") return;
    const seg = e.target.closest(".seg"), next = usable(seg) ? seg : null;
    if (next === hovering) return;
    if (next) lensTo(next, "hover"); else if (hovering) lensTo(hovering, "off");
    hovering = next;
    return;
  }
  const seg = document.elementFromPoint(e.clientX, e.clientY)?.closest(".seg");
  if (seg && seg !== pressing && usable(seg)) { delete pressing.dataset.down; pressing = seg; seg.dataset.down = ""; lensTo(seg, "press"); }
});
const unpress = () => {
  if (!pressing) return;
  delete pressing.dataset.down;
  if (hovering && usable(hovering)) lensTo(hovering, "hover"); else lensTo(pressing, "off");
  pressing = null; origin = null;
};
// Slide across the bar and let go on another button: that button acts once, as in the Axcel tab bar.
toolbar.addEventListener("pointerup", (e) => {
  const over = document.elementFromPoint(e.clientX, e.clientY)?.closest(".seg");
  if (pressing && origin && pressing !== origin && over === pressing) { const target = pressing; swallowUntil = performance.now() + 500; unpress(); target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })); }
  else unpress();
});
// The browser's own click for that press is spent wherever it lands (on a phone the bar may be inert by then, so it
// would reach the slab and close the panel that just opened).
document.addEventListener("click", (e) => { if (e.isTrusted && performance.now() < swallowUntil) { swallowUntil = 0; e.stopPropagation(); e.preventDefault(); } }, true);
toolbar.addEventListener("pointercancel", unpress);
toolbar.addEventListener("pointerleave", () => { const was = pressing || hovering; hovering = null; unpress(); if (was) lensTo(was, "off"); });
// A key press ends when focus leaves its button; a pointer press ends on release, cancel or leave (in WebKit the press
// itself can blur the previously focused button).
toolbar.addEventListener("focusout", (e) => { if (byKey && !pressing?.contains(e.relatedTarget)) unpress(); });
toolbar.addEventListener("keydown", (e) => { const seg = e.target.closest(".seg"); if (seg && (e.key === " " || e.key === "Enter") && !e.repeat) { pressing = seg; byKey = true; seg.dataset.down = ""; lensTo(seg, "press"); } });
document.addEventListener("keyup", (e) => { if (e.key === " " || e.key === "Enter") unpress(); });

/* ---------- Sidebar: the glass lens under the current tab ---------- */
const tabs = $("#tabs"), tabLens = tabs.querySelector(".lens");
function placeLens(stretchFrom) {
  const cur = tabs.querySelector('[aria-current="page"]'); if (!cur) return;
  const li = cur.parentElement, to = li.offsetTop;
  tabLens.style.setProperty("--lt", `${to}px`);
  tabLens.style.setProperty("--lh", `${cur.offsetHeight}px`);
  if (stretchFrom == null || reduced || stretchFrom === to) return;
  const d = Math.min(3, Math.abs(to - stretchFrom) / 42);
  tabLens.style.transformOrigin = to > stretchFrom ? "50% 0%" : "50% 100%";
  tabLens.animate([{ transform: "scale(1)" }, { transform: `scale(${1 - 0.03 * d}, ${1 + 0.16 * d})`, offset: 0.4 }, { transform: "scale(1)" }], { duration: 440, easing: "cubic-bezier(0.3, 0, 0.2, 1)", composite: "add" });
}
// Scripts are keyed by the tab's id, never by its name.
const scripts = new Map([
  ["main", col.innerHTML],
  ["hook", `<span class="caret" aria-hidden="true"></span><h3>Opening hook</h3><p>Raise your hand if you have ever forgotten a line you knew by heart. Keep it up if it happened in front of people.</p><p>That moment is what this project is about.</p>`],
  ["qa", `<span class="caret" aria-hidden="true"></span><h3>How does it follow my voice?</h3><p>It listens on the device and matches each word you say to the script, so it knows where you are even when you pause or skip.</p><h3>What if I change the wording?</h3><p>You choose word-for-word or meaning. In meaning mode, close paraphrases count as said.</p>`],
]);
const EMPTY = `<span class="caret" aria-hidden="true"></span><p class="empty-note">This tab is empty.</p>`;
let blank = false, nextId = 1;
const currentTab = () => tabs.querySelector('[aria-current="page"]');
function showScript(id) {
  if (run) stopRehearsal();
  blank = !scripts.has(id);
  col.innerHTML = scripts.get(id) ?? EMPTY;
  for (const b of [$("#rehearse"), $("#blackout")]) b.disabled = blank;
  script.scrollTop = 0;
  if (!reduced) col.animate([{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], { duration: 220, easing: "cubic-bezier(.2,.8,.2,1)" });
}
function selectTab(btn, { stay = false } = {}) {
  const was = currentTab();
  if (was === btn) return;
  const from = was?.parentElement.offsetTop;
  tabs.querySelectorAll(".tab").forEach((t) => t.removeAttribute("aria-current"));
  btn.setAttribute("aria-current", "page");
  placeLens(from);
  showScript(btn.dataset.id);
  if (phone.matches && !stay) setLayout(0, 0, { focus: true });
}
placeLens();
tabs.addEventListener("click", (e) => { const t = e.target.closest(".tab"); if (t && !t.querySelector("input")) selectTab(t); });
tabs.addEventListener("dblclick", (e) => { const t = e.target.closest(".tab"); if (t) rename(t); });
tabs.addEventListener("keydown", (e) => { const t = e.target.closest(".tab"); if (t && e.key === "F2") rename(t); });
// Rename in place: Enter keeps, Escape restores (and removes a tab that was only just added).
function rename(tab, fresh = false, back = null) {
  if (tab.querySelector("input")) return;
  const old = tab.textContent.trim();
  const input = document.createElement("input");
  input.value = fresh ? "" : old; input.placeholder = "Tab name"; input.setAttribute("aria-label", "Tab name");
  tab.textContent = ""; tab.classList.add("renaming"); tab.append(input); input.focus({ preventScroll: true }); input.select();
  let done = false;
  const finish = (keep) => {
    if (done) return; done = true;
    const name = input.value.trim();
    tab.classList.remove("renaming");
    if (!keep && fresh) { removeTab(tab, back); return; }
    const final = keep && name ? name : old;
    tab.textContent = final; tab.title = final;
    if (tab.isConnected && !tab.closest("[inert]")) tab.focus({ preventScroll: true });
  };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); finish(true); } if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finish(false); } });
  input.addEventListener("blur", () => finish(true));
}
function removeTab(tab, back) {
  const li = tab.parentElement;
  back = back?.isConnected ? back : li.previousElementSibling?.querySelector(".tab");
  li.remove();
  if (back) { back.setAttribute("aria-current", "page"); placeLens(); showScript(back.dataset.id); back.focus({ preventScroll: true }); }
}
$("#add-tab").addEventListener("click", () => {
  const li = document.createElement("li");
  li.innerHTML = `<button class="tab" data-id="new-${nextId++}" title="Untitled tab">Untitled tab</button>`;
  tabs.append(li);
  if (!reduced) li.animate([{ opacity: 0, transform: "translateY(-6px)" }, { opacity: 1, transform: "none" }], POP);
  const t = li.firstElementChild, back = currentTab();
  selectTab(t, { stay: true });
  rename(t, true, back);
});
$("#close-sidebar").addEventListener("click", () => setLayout(0, open.ai(), { focus: true }));
$("#close-coach").addEventListener("click", () => setLayout(open.side(), 0, { focus: true }));

/* ---------- Logo: "dgn!" opens into "don't get nervous!"; the account slides away under the slab ---------- */
const logo = $("#logo"), sbTop = $("#sb-top"), account = $("#account");
const logoSpring = frame.spring("logo", { ...MOTION.logo, value: 0 });
frame.on("write", () => sbTop.style.setProperty("--logo", Math.max(0, logoSpring.value).toFixed(4)));
const measureLogo = () => logo.querySelectorAll(".lx").forEach((x) => x.style.setProperty("--w", `${x.firstElementChild.scrollWidth}px`));
measureLogo(); document.fonts?.ready.then(measureLogo);
const setLogo = (on) => { logoSpring.set(on ? 1 : 0, { instant: reduced }); account.inert = on; syncMenu(); };
logo.addEventListener("pointerenter", (e) => { if (e.pointerType === "mouse") setLogo(true); });
logo.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") setLogo(false); });
logo.addEventListener("click", (e) => { e.preventDefault(); if (logoSpring.target < 1) return setLogo(true); toast("Home is the next screen to build"); });
logo.addEventListener("keydown", (e) => { if (e.key === "Escape") { setLogo(false); logo.focus(); } });
logo.addEventListener("blur", () => setLogo(false));
document.addEventListener("pointerdown", (e) => { if (logoSpring.target && !logo.contains(e.target)) setLogo(false); });

/* ---------- Menus and toast (glass) ---------- */
const MENU_IN = [{ opacity: 0, transform: "translateY(-6px) scale(0.86)" }, { opacity: 1, offset: 0.3 }, { opacity: 1, transform: "none" }];
const MENU_OUT = [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "scale(0.92)" }];
const INSET = 12;
// A menu opens from its button and always lands fully on screen, INSET px from every edge.
function showMenu(menu, anchor, align, { keyboard = false } = {}) {
  if (openMenu && openMenu !== menu) hideMenu(openMenu);
  const wasHidden = menu.hidden;
  menu.hidden = false; menu.inert = false; menu._armed = false; menu._align = align; menu._anchor = anchor;
  const r = anchor.getBoundingClientRect(), { left } = placeMenu(menu), w = menu.offsetWidth;
  menu.hidden = wasHidden; // measured; present() runs the entrance from hidden
  menu.style.transformOrigin = `${Math.max(0, Math.min(w, r.left + r.width / 2 - left))}px top`;
  anchor.setAttribute("aria-expanded", "true");
  openMenu = menu;
  present(menu, true, { enter: MENU_IN, exit: MENU_OUT, timing: MENU });
  // From the keyboard, focus the first item; from a press, the menu itself (arrow keys still reach the items).
  (keyboard ? menu.querySelector("button") : menu).focus({ preventScroll: true });
}
function placeMenu(menu) {
  const r = menu._anchor.getBoundingClientRect(), a = app.getBoundingClientRect(), w = menu.offsetWidth, h = menu.offsetHeight;
  const left = Math.max(INSET, Math.min(innerWidth - INSET - w, menu._align === "right" ? r.right - w : r.left));
  const top = Math.max(INSET, Math.min(innerHeight - INSET - h, r.bottom + 8));
  menu.style.right = ""; menu.style.left = `${left - a.left}px`; menu.style.top = `${top - a.top}px`;
  return { left };
}
// An open menu follows its anchor (slab slides, window resizes). If the anchor is hidden, inert or off screen, the menu
// closes and focus goes to a visible opener: the panel's toggle for a menu that lived in that panel.
function syncMenu() {
  if (!openMenu) return;
  const menu = openMenu, anchor = menu._anchor, r = anchor.getBoundingClientRect();
  const gone = anchor.closest("[inert]") || !r.width || r.right <= 0 || r.left >= innerWidth || r.bottom <= 0 || r.top >= innerHeight;
  if (!gone) { placeMenu(menu); return; }
  const lost = menu.contains(document.activeElement) || document.activeElement === document.body;
  hideMenu(menu, { refocus: false });
  const opener = sidebar.contains(anchor) ? $("#toggle-sidebar") : anchor;
  if (lost && !opener.closest("[inert]")) opener.focus({ preventScroll: true });
}
frame.on("reconcile", syncMenu);
// refocus: put focus back on the menu's button when it was inside the menu (Escape, choosing, an outside click).
function hideMenu(menu, { refocus = true } = {}) {
  if (!menu || menu.hidden || openMenu !== menu) return;
  menu._anchor?.setAttribute("aria-expanded", "false");
  openMenu = null;
  const inside = menu.contains(document.activeElement) || document.activeElement === document.body;
  if (refocus && inside) menu._anchor?.focus({ preventScroll: true });
  menu.inert = true; // a closing menu can't take focus or clicks while it fades
  present(menu, false, { enter: MENU_IN, exit: MENU_OUT });
}
// Menus open on press. The click that ends that same press is spent; a keyboard click (detail 0) always toggles.
function menuButton(btn, menu, align) {
  let spent = false;
  const toggle = (keyboard) => (openMenu === menu ? hideMenu(menu) : showMenu(menu, btn, align, { keyboard }));
  btn.addEventListener("pointerdown", (e) => { if (e.button > 0 || btn.closest("[inert]")) return; spent = true; e.preventDefault(); toggle(false); });
  btn.addEventListener("click", (e) => { e.stopPropagation(); if (e.detail !== 0 && spent) { spent = false; return; } spent = false; toggle(e.detail === 0); });
}
menuButton($("#more"), $("#more-menu"), "right");
menuButton(account, $("#account-menu"), "left");
const focusable = "button, a[href], input, select, textarea, [tabindex]:not([tabindex='-1'])";
document.addEventListener("pointerdown", (e) => {
  if (!openMenu || openMenu.contains(e.target) || openMenu._anchor.contains(e.target)) return;
  const anchor = openMenu._anchor;
  hideMenu(openMenu);
  // A press on empty space would drop focus to the page: keep it on the menu's button.
  if (!e.target.closest?.(focusable)) setTimeout(() => { if (document.activeElement === document.body || !document.activeElement?.closest(focusable)) anchor.focus({ preventScroll: true }); });
});
for (const m of document.querySelectorAll(".menu")) {
  m.addEventListener("keydown", (e) => {
    if (e.key === "Tab") { e.preventDefault(); hideMenu(m); return; }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const items = [...m.querySelectorAll("button")], i = items.indexOf(document.activeElement), last = items.length - 1;
    const up = e.key === "ArrowUp" || e.key === "End";
    // From the menu itself (opened by a press), Down lands on the first item and Up on the last.
    const next = e.key === "Home" ? 0 : e.key === "End" ? last : i < 0 ? (up ? last : 0) : (i + (up ? -1 : 1) + items.length) % items.length;
    items[next].focus();
  });
  m.addEventListener("focusout", (e) => { if (openMenu === m && e.relatedTarget && !m.contains(e.relatedTarget)) hideMenu(m, { refocus: false }); });
  // Only a press that starts inside the menu chooses an item, never the release of the press that opened it.
  m.addEventListener("pointerdown", () => { m._armed = true; });
  m.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    if (e.detail !== 0 && !m._armed) return;
    hideMenu(m);
    if (b.dataset.act === "rename") return renameCurrent();
    toast(`${b.textContent.trim()} comes later`);
  });
}
function renameCurrent() {
  const tab = currentTab(); if (!tab) return;
  if (!open.side()) setLayout(...fit(1, phone.matches || tablet.matches ? 0 : open.ai()));
  rename(tab);
}
const toastEl = $("#toast");
let toastTimer = 0;
const TOAST_IN = [{ opacity: 0, transform: "translateY(24px) scale(0.96)" }, { opacity: 1, offset: 0.35 }, { opacity: 1, transform: "none" }];
const TOAST_OUT = [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(16px) scale(0.98)" }];
function toast(text) {
  toastEl.textContent = text;
  present(toastEl, true, { enter: TOAST_IN, exit: TOAST_OUT, timing: TOAST });
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => present(toastEl, false, { enter: TOAST_IN, exit: TOAST_OUT, exitTiming: { duration: 200, easing: EXIT.easing } }), text.length > 32 ? 4000 : 3000);
}

/* ---------- Coach ---------- */
const thread = $("#thread"), composer = $("#composer"), input = composer.querySelector("input");
function say(kind, text) {
  const p = document.createElement("p");
  p.className = kind; p.textContent = text; thread.append(p);
  thread.scrollTo({ top: thread.scrollHeight, behavior: reduced ? "auto" : "smooth" });
  if (!reduced) p.animate([{ opacity: 0, transform: `translateY(8px) scale(0.96)` }, { opacity: 1, transform: "none" }], POP);
  if (kind === "said-coach" && !open.ai()) announce(`Coach: ${text}`);
}
composer.addEventListener("submit", () => {
  const text = input.value.trim(); if (!text) return;
  input.value = ""; say("said-me", text);
  setTimeout(() => say("said-coach", "Run the Opening once more and I’ll tell you which line slips."), 650);
});

/* ---------- Rehearse: the slab becomes the stage ---------- */
const strip = $("#listening"), clock = strip.querySelector(".time"), bars = [...strip.querySelectorAll(".meter i")];
const others = [...toolbar.querySelectorAll(".seg:not(#rehearse)")], rehearseBtn = $("#rehearse");
const STRIP_IN = [{ opacity: 0, transform: "translateY(-8px) scale(0.92)" }, { opacity: 1, transform: "none" }];
const STRIP_OUT = [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(-6px) scale(0.96)" }];
let run = null, before = null, ticker = 0;
function startRehearsal() {
  if (run || blank || inBlackout) return;
  before = [open.side(), open.ai()];
  hideMenu(openMenu);
  app.dataset.mode = "rehearse";
  rehearseBtn.setAttribute("aria-label", "Stop"); rehearseBtn.title = "Stop (R)";
  for (const b of others) b.inert = true;
  setLayout(0, 0);
  prepareScript(col); resetScript(col);
  const token = {};
  run = token;
  enterStrip(token);
  script.scrollTo({ top: 0, behavior: reduced ? "auto" : "smooth" });
  let secs = 0; clock.textContent = "0:00";
  ticker = setInterval(() => { secs++; clock.textContent = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`; }, 1000);
  setTimeout(() => {
    if (run !== token) return;
    token.player = playRehearsal({
      col, caret: col.querySelector(".caret"), scroller: script, seed: Number(params.get("seed")) || 1,
      onLevel: (lv) => lv.forEach((l, i) => bars[i].style.setProperty("--lv", l.toFixed(2))),
      onMiss: (word) => { if (!reduced) shake.set(0, { velocity: -110 }); const w = word?.textContent?.trim(); if (w) announce(`Missed: ${w}`); },
      onDone: ({ said = 0, wrong = 0 } = {}) => { if (run !== token) return; toast(`You said ${said} of ${said + wrong} words from memory`); setTimeout(() => run === token && stopRehearsal(true), 900); },
    });
  }, reduced ? 0 : 420);
}
// On a narrow screen the strip's place is still under the wide bar when rehearsal starts: it enters once the bar has
// narrowed (on Stop, CSS holds the bar's widening until the strip has gone).
function enterStrip(token) {
  const show = () => { if (run === token) present(strip, true, { enter: STRIP_IN, exit: STRIP_OUT }); };
  strip.hidden = false; const s = strip.getBoundingClientRect(); strip.hidden = true;
  const bar = toolbar.getBoundingClientRect();
  if (reduced || s.right + 8 <= bar.left || s.bottom <= bar.top || s.top >= bar.bottom) return show();
  Promise.all(toolbar.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => {}))).then(show);
}
function stopRehearsal(keep = false) {
  if (!run) return;
  run.player?.stop?.(); run = null; clearInterval(ticker);
  present(strip, false, { enter: STRIP_IN, exit: STRIP_OUT, exitTiming: { duration: 160, easing: "ease-in" } });
  delete app.dataset.mode;
  rehearseBtn.setAttribute("aria-label", "Rehearse"); rehearseBtn.title = "Rehearse (R)";
  for (const b of others) b.inert = false;
  if (!keep) resetScript(col);
  // The width may have changed during the take: reopen what fits now.
  if (before) setLayout(...(phone.matches ? [0, 0] : fit(...before)));
  if (toolbar.contains(document.activeElement) || document.activeElement === document.body) $("#rehearse").focus({ preventScroll: true });
}
$("#rehearse").addEventListener("click", () => (run ? stopRehearsal() : startRehearsal()));

/* ---------- Blackout: the lights go down (the shared scene), then come back to exactly this ---------- */
let inBlackout = false;
async function blackout() {
  if (inBlackout || run || blank) return;
  inBlackout = true; hideMenu(openMenu); // focus inside the menu goes back to its button, which Blackout restores
  const focus = document.activeElement;
  app.inert = true; recede.set(1, { instant: reduced });
  const text = [...col.querySelectorAll("p")].slice(0, 2).map((p) => p.textContent).join(" ");
  await openBlackout({ text, seed: Number(params.get("seed")) || 1, onLeave: () => recede.set(0, { instant: reduced }) });
  app.inert = false; inBlackout = false;
  focus?.focus?.({ preventScroll: true });
}
$("#blackout").addEventListener("click", blackout);

/* ---------- Keyboard: a shortcut works only when its button would ---------- */
const typing = (e) => e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
document.addEventListener("keydown", (e) => {
  if (inBlackout) return;
  if (e.key === "Escape") {
    if (openMenu) { hideMenu(openMenu); return; }
    if (run) return stopRehearsal();
    // Escape closes the panel that holds focus, at every width; on a phone it closes whichever panel is open.
    if (open.side() && sidebar.contains(e.target)) return setLayout(0, open.ai(), { focus: true });
    if (open.ai() && coach.contains(e.target)) return setLayout(open.side(), 0, { focus: true });
    if (phone.matches && (open.side() || open.ai())) setLayout(0, 0, { focus: true });
    return;
  }
  if (e.metaKey || e.ctrlKey) {
    if (!["\\", "j", "J", "."].includes(e.key)) return;
    e.preventDefault();
    if (run) return;
    if (e.key === "\\") toggleSide();
    else if (e.key === ".") setLayout(0, 0, { focus: true });
    else toggleCoach();
    return;
  }
  if (typing(e) || e.altKey) return;
  if (e.key === "r" || e.key === "R") run ? stopRehearsal() : startRehearsal();
  if ((e.key === "b" || e.key === "B") && !run) blackout();
});
const relayout = () => { if (run) return; if (phone.matches) setLayout(0, 0, { instant: true }); else setLayout(...fit(tablet.matches ? open.side() && !open.ai() : 1, tablet.matches ? open.ai() : 1), { instant: true }); placeLens(); };
phone.addEventListener("change", relayout); tablet.addEventListener("change", relayout);
window.addEventListener("resize", () => { placeLens(); if (held) rehold(); });

/* ---------- Scheme, glass, the slab ---------- */
if (params.get("scroll")) requestAnimationFrame(() => { script.scrollTop = Number(params.get("scroll")); });
if (!params.get("scheme")) matchMedia("(prefers-color-scheme: dark)").addEventListener("change", (e) => { html.dataset.scheme = e.matches ? "dark" : "light"; refreshLiquidGlass(); });
startLiquidGlass();
if (params.get("engine") === "css") { html.dataset.engine = "css"; html.dataset.ready = "1"; }
else import("./slab.js").then((m) => m.startSlab({ frame, el: slab })).catch((err) => { console.warn("Slab renderer off:", err.message); html.dataset.engine = "css"; html.dataset.ready = "1"; });

window.lookDemo = {
  layout: (name) => setLayout(...(layouts[name] || layouts.main)),
  rehearse: startRehearsal, blackout, logo: setLogo,
  menu: () => showMenu($("#more-menu"), $("#more"), "right"),
  send: (t = "How do I stop rushing the ending?") => { input.value = t; composer.requestSubmit(); },
  press: (sel) => { const s = document.querySelector(sel); s.dataset.down = ""; lensTo(s, "press"); setTimeout(() => { delete s.dataset.down; lensTo(s, "off"); }, 220); },
};
