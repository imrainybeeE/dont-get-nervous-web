// Home's grid after a change: every card goes from where it was drawn to its new place by the shortest path, nothing
// enters from off-screen or crosses the buddy, a new card fades or scales in, and a gone card leaves in place.
// Draws each card's box on every animation frame after Delete, Duplicate, Archive and Undo.
// Usage: node app/scripts/wire/home-reflow.mjs [chromium|webkit] [width]   (PORT=<port> reuses a running dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const { chromium, webkit } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
const engineName = process.argv[2] === "webkit" ? "webkit" : "chromium";
const engine = engineName === "webkit" ? webkit : chromium;
const width = Number(process.argv[3]) || 1440;
let failed = 0;
const ok = (name, pass, detail) => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${name}${pass || detail === undefined ? "" : "  " + JSON.stringify(detail)}`); };

// Records, on every frame for `ms`, each card's drawn box and opacity, the buddy's box and any leaving copy.
const record = (page, ms) => page.evaluate(ms => new Promise(resolve => {
  const frames = [], start = performance.now();
  const box = el => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; };
  const step = () => {
    const cards = {};
    for (const slot of document.querySelectorAll(".home-documents > li[data-id]")) {
      const card = slot.querySelector(".home-document");
      if (card) cards[slot.dataset.id] = { ...box(card), opacity: Number(getComputedStyle(slot).opacity) };
    }
    const buddy = document.querySelector(".home-companion .home-buddy");
    const leaving = document.querySelectorAll(".home-documents > [data-leaving]"), ghosts = leaving.length;
    frames.push({ t: performance.now() - start, cards, buddy: buddy && box(buddy), ghosts, ghost: ghosts ? Number(getComputedStyle(leaving[0]).opacity) : null });
    if (performance.now() - start < ms) requestAnimationFrame(step); else resolve(frames);
  };
  requestAnimationFrame(step);
}), ms);

const intersect = (a, b, inset = 6) => a.x + inset < b.x + b.w && b.x + inset < a.x + a.w && a.y + inset < b.y + b.h && b.y + inset < a.y + a.h;

// Checks one recorded change. `before` are the boxes just before the change.
function judge(label, before, frames, { added = [], removed = [] } = {}) {
  const last = frames.at(-1).cards;
  const view = { w: width, h: 900 };
  const problems = [];
  for (const [id, end] of Object.entries(last)) {
    const start = before[id];
    const path = frames.map(f => f.cards[id]).filter(Boolean);
    if (!start) continue;
    const travel = Math.hypot(end.x - start.x, end.y - start.y);
    const slack = Math.max(12, travel * .12);
    const lo = { x: Math.min(start.x, end.x) - slack, y: Math.min(start.y, end.y) - slack };
    const hi = { x: Math.max(start.x, end.x) + slack, y: Math.max(start.y, end.y) + slack };
    for (const p of path) {
      if (p.x < lo.x || p.x > hi.x || p.y < lo.y || p.y > hi.y) { problems.push({ id: id.slice(0, 4), off: "path", at: [Math.round(p.x), Math.round(p.y)], from: [Math.round(start.x), Math.round(start.y)], to: [Math.round(end.x), Math.round(end.y)] }); break; }
      if (p.x + p.w < -4 || p.x > view.w + 4 || p.y + p.h < -4) { problems.push({ id: id.slice(0, 4), off: "screen", at: [Math.round(p.x), Math.round(p.y)] }); break; }
    }
    // A card may not pass over the buddy unless it starts or ends there.
    const buddy = frames.at(-1).buddy;
    if (buddy && !intersect(start, buddy) && !intersect(end, buddy) && path.some(p => intersect(p, buddy, 12)))
      problems.push({ id: id.slice(0, 4), off: "buddy" });
  }
  ok(`${label}: every card glides straight to its place, on screen, clear of the buddy`, problems.length === 0, problems);
  for (const id of added) {
    const first = frames.find(f => f.cards[id])?.cards[id];
    const end = last[id];
    ok(`${label}: the new card fades or scales in`, !!first && !!end && (first.opacity < .9 || first.w < end.w * .97), { first, end });
  }
  // The library applies the change a moment after the click: time everything from the first frame that shows it.
  const key = f => Object.keys(f.cards).sort().join();
  const changed = Math.max(0, frames.findIndex(f => key(f) !== key(frames[0])));
  const after = frames.slice(changed, changed + 6);
  if (removed.length) ok(`${label}: the gone card leaves in place`, after.some(f => f.ghosts > 0), after.map(f => f.ghosts));
  const moving = frames.filter(f => Object.entries(f.cards).some(([id, c]) => last[id] && (Math.abs(c.x - last[id].x) > .5 || Math.abs(c.y - last[id].y) > .5)));
  const took = moving.length ? moving.at(-1).t - frames[changed].t : 0;
  ok(`${label}: settles within 700 ms of the change`, took < 700, { took, changedAt: frames[changed].t });
}

async function run(base) {
  const browser = await engine.launch(launchOptions(engine));
  try {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
    const ids = () => page.$$eval(".home-documents > li[data-id]", slots => slots.map(slot => slot.dataset.id));
    const boxes = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll(".home-documents > li[data-id]")].map(slot => {
      const r = slot.querySelector(".home-document").getBoundingClientRect();
      return [slot.dataset.id, { x: r.left, y: r.top, w: r.width, h: r.height }];
    })));
    const menu = async (index, item) => {
      await page.locator(".home-document").nth(index).hover();
      await page.locator(".home-more").nth(index).click();
      await page.getByRole("menuitem", { name: item, exact: true }).waitFor();
      // The menu springs open; let it land so the press (and the recording around it) starts on time.
      await page.waitForTimeout(500);
    };
    const count = n => page.waitForFunction(n => document.querySelectorAll(".home-documents > li[data-id]").length === n, n, { timeout: 15000 });

    await page.goto(base + "#/home");
    await page.getByRole("button", { name: "English sample" }).click();
    await page.waitForFunction(() => location.hash.startsWith("#/doc/"), null, { timeout: 15000 });
    await page.evaluate(() => { location.hash = "#/home"; });
    await page.getByRole("heading", { name: "Your speeches" }).waitFor({ timeout: 15000 });
    for (let n = 2; n <= 4; n++) {
      await menu(0, "Duplicate");
      await page.getByRole("menuitem", { name: "Duplicate", exact: true }).click();
      await count(n);
      await page.waitForTimeout(800);
    }

    // Delete the first card: the rest close the gap.
    let before = await boxes(), start = await ids();
    await menu(0, "Delete");
    let recording = record(page, 900);
    await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
    const deleting = await recording;
    judge("Delete", before, deleting, { removed: [start[0]] });
    const shown = deleting.findIndex(f => f.ghost !== null), seen = deleting[shown];
    const soon = seen && deleting.find(f => f.t >= seen.t + 60 && f.ghost !== null);
    ok("Delete: the card is visibly leaving within 60 ms", !!soon && soon.ghost <= .75, deleting.slice(shown, shown + 6).map(f => [Math.round(f.t), f.ghost]));

    // Undo: the card comes back and the others make room.
    await page.waitForTimeout(200);
    before = await boxes();
    recording = record(page, 900);
    await page.getByRole("button", { name: "Undo" }).first().click();
    let frames = await recording;
    judge("Undo", before, frames, { added: Object.keys(frames.at(-1).cards).filter(id => !before[id]) });

    // Duplicate the last card: a new card appears next to it.
    await page.waitForTimeout(600);
    before = await boxes();
    const n = (await ids()).length;
    await menu(n - 1, "Duplicate");
    recording = record(page, 1400);
    await page.getByRole("menuitem", { name: "Duplicate", exact: true }).click();
    frames = await recording;
    judge("Duplicate", before, frames, { added: Object.keys(frames.at(-1).cards).filter(id => !before[id]) });

    // Archive the second card.
    await page.waitForTimeout(600);
    before = await boxes(); start = await ids();
    await menu(1, "Archive");
    recording = record(page, 900);
    await page.getByRole("menuitem", { name: "Archive", exact: true }).click();
    judge("Archive", before, await recording, { removed: [start[1]] });

    // Three changes in quick succession.
    await page.waitForTimeout(600);
    before = await boxes();
    recording = record(page, 1600);
    await menu(0, "Duplicate");
    await page.getByRole("menuitem", { name: "Duplicate", exact: true }).click();
    await page.waitForTimeout(120);
    await menu(2, "Delete");
    await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
    await page.waitForTimeout(120);
    await menu(1, "Archive");
    await page.getByRole("menuitem", { name: "Archive", exact: true }).click();
    frames = await recording;
    const problems = [];
    for (const f of frames) for (const [id, c] of Object.entries(f.cards))
      if (c.x + c.w < -4 || c.x > width + 4 || c.y + c.h < -4) problems.push({ id: id.slice(0, 4), t: Math.round(f.t), at: [Math.round(c.x), Math.round(c.y)] });
    ok("Quick Duplicate, Delete, Archive: no card leaves the screen", problems.length === 0, problems.slice(0, 4));
    ok("no page errors", errors.length === 0, errors);
  } finally {
    await browser.close();
  }
}

if (process.env.PORT) await run(`http://127.0.0.1:${process.env.PORT}/`);
else await withApp(run);
process.exit(failed ? 1 : 0);
