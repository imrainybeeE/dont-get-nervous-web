// Home's layout on each screen. On a landscape screen the speeches fill the left two thirds and the buddy sits centred in
// the right third, past a quiet line; on a phone or a portrait iPad it has a band above the speeches, which take the full
// width. Renaming puts a field where the title is, over no other text and clear of the card's "···" button.
// Usage: node app/scripts/wire/home-layout.mjs [chromium|webkit]   (PORT=<port> reuses a running dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const { chromium, webkit } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
let failed = 0;
const ok = (name, pass, detail) => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${name}${pass || detail === undefined ? "" : "  " + JSON.stringify(detail)}`); };

const devices = {
  laptop: { viewport: { width: 1440, height: 900 } },
  "iPad landscape": { viewport: { width: 1366, height: 1024 }, hasTouch: true },
  "iPad portrait": { viewport: { width: 1024, height: 1366 }, hasTouch: true },
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true },
  "small phone": { viewport: { width: 320, height: 568 }, hasTouch: true },
};

const measure = page => page.evaluate(() => {
  const box = el => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
  const shelf = document.querySelector(".home-shelf"), buddy = document.querySelector(".home-companion .home-buddy");
  const line = document.querySelector(".home-companion") && getComputedStyle(document.querySelector(".home-companion"), "::before");
  return {
    shelf: shelf && box(shelf), buddy: buddy && box(buddy), heading: box(document.querySelector("#home-heading")),
    cards: [...document.querySelectorAll(".home-documents .home-document")].map(box),
    inGrid: !!document.querySelector(".home-documents .home-buddy"),
    line: line ? { left: line.borderLeftWidth, bottom: line.borderBottomWidth } : null,
    width: document.documentElement.clientWidth,
  };
});

async function rename(page, label) {
  const slot = page.locator(".home-card-slot").first();
  await slot.hover().catch(() => {});
  await slot.locator(".home-more").click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await page.waitForTimeout(200);
  const short = await page.evaluate(() => document.querySelector(".home-rename").getBoundingClientRect().height);
  await page.keyboard.type(" and a much longer name that needs more lines");
  await page.waitForTimeout(100);
  const state = await page.evaluate(() => {
    const field = document.querySelector(".home-rename"), slot = field.closest(".home-card-slot");
    const r = field.getBoundingClientRect(), title = slot.querySelector(".home-document-title").getBoundingClientRect();
    const visible = el => el && getComputedStyle(el).visibility === "visible" && Number(getComputedStyle(el).opacity) > 0;
    const covered = [...slot.querySelectorAll(".home-document > *, .home-more")].filter(el => {
      const b = el.getBoundingClientRect();
      return visible(el) && b.bottom > r.top && b.top < r.bottom && b.right > r.left && b.left < r.right;
    }).map(el => el.className);
    const padding = parseFloat(getComputedStyle(field).paddingLeft);
    const t = getComputedStyle(slot.querySelector(".home-document")).transform;
    return { dx: r.left + padding - title.left, dy: r.top + parseFloat(getComputedStyle(field).paddingTop) - title.top, t, covered, height: r.height, fits: field.scrollHeight <= field.clientHeight + 1,
      aligned: Math.abs(r.left + padding - title.left) < 1.5 && Math.abs(r.top + parseFloat(getComputedStyle(field).paddingTop) - title.top) < 1.5 };
  });
  ok(`${label}: the rename field covers no other text and no "···"`, state.covered.length === 0, state.covered);
  ok(`${label}: the field's text starts where the title's does`, state.aligned, state);
  ok(`${label}: the field grows with the name, showing all of it`, state.height > short && state.fits, { short, ...state });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
  ok(`${label}: Escape gives the card back its title and text`, await page.evaluate(() => {
    const slot = document.querySelector(".home-card-slot");
    return !document.querySelector(".home-rename") && [".home-document-title", ".home-document-preview"].every(s => getComputedStyle(slot.querySelector(s)).visibility === "visible");
  }));
}

async function run(base) {
  const browser = await engine.launch(launchOptions(engine));
  try {
    for (const [label, device] of Object.entries(devices)) {
      const context = await browser.newContext(device);
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", e => errors.push(e.message));
      await page.goto(base + "#/home");
      await page.getByRole("button", { name: "English sample" }).click();
      await page.waitForFunction(() => location.hash.startsWith("#/doc/"), null, { timeout: 30000 });
      await page.evaluate(() => { location.hash = "#/home"; });
      await page.getByRole("heading", { name: "Your speeches" }).waitFor({ timeout: 15000 });
      await page.waitForTimeout(900);
      const m = await measure(page);
      ok(`${label}: the buddy has a place of its own, outside the speeches' grid`, !!m.buddy && !m.inGrid, m);
      if (label === "laptop" || label === "iPad landscape") {
        const third = m.width / 2 + (m.shelf.right - m.width / 2);
        ok(`${label}: the speeches fill the left, the buddy is centred to their right past a line`,
          m.line?.left === "1px" && m.cards.every(c => c.right <= m.shelf.right) && m.buddy.left > m.shelf.right && m.shelf.width > m.buddy.left - m.shelf.left - m.shelf.width, { m, third });
        const column = await page.evaluate(() => document.querySelector(".home-companion").getBoundingClientRect().toJSON());
        // Level with the cards (sketch 4): screens-cards.mjs checks its height.
        ok(`${label}: the buddy is centred across its column`, Math.abs((m.buddy.left + m.buddy.right) / 2 - (column.left + column.right) / 2) < 2, { buddy: m.buddy, column });
      } else {
        ok(`${label}: the buddy has a band above the speeches, past a line`, m.buddy.bottom <= m.heading.top && m.line?.bottom === "1px", m);
        if (label !== "iPad portrait") ok(`${label}: each speech card takes the full width`, m.cards.length > 0 && m.cards.every(c => c.width >= m.shelf.width - 1), m.cards.map(c => Math.round(c.width)));
        else ok(`${label}: the speeches use the full width`, m.shelf.width >= m.width - 2 * 48, m.shelf);
      }
      await rename(page, label);
      if (label === "laptop") {
        // Undo toasts look like the workspace's: a pill sized to its words, the Undo in the accent, a quiet × after it.
        const slot = page.locator(".home-card-slot").first();
        await slot.hover();
        await slot.locator(".home-more").click();
        await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
        await page.waitForTimeout(600);
        const look = await page.evaluate(() => {
          const toast = document.querySelector(".dgn-toast"), undo = toast?.querySelector(".toast-action");
          const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim();
          const probe = document.createElement("i"); probe.style.color = accent; document.body.append(probe);
          const accentColor = getComputedStyle(probe).color; probe.remove();
          return toast && { text: toast.textContent, undo: undo?.textContent, undoColor: undo && getComputedStyle(undo).color, accentColor,
            radius: getComputedStyle(toast).borderTopLeftRadius, width: Math.round(toast.getBoundingClientRect().width),
            dismiss: !!toast.querySelector(".toast-dismiss") };
        });
        ok(`${label}: Home's undo toast has the workspace's look`, !!look && /^Deleted “.+”/.test(look.text) && look.undo === "Undo" && look.undoColor === look.accentColor
          && look.radius === "23px" && look.width < 480 && look.dismiss, look);
        // A link to a speech that isn't there keeps the header, and its logo leads Home.
        await page.evaluate(() => { location.hash = "#/doc/nothing-here"; });
        await page.getByRole("heading", { name: "That speech isn't here" }).waitFor({ timeout: 15000 });
        const logo = await page.evaluate(() => { const el = document.querySelector("#logo"); const r = el?.getBoundingClientRect(); return el && { href: el.getAttribute("href"), x: Math.round(r.left), y: Math.round(r.top) }; });
        ok(`${label}: the unknown-link screen has the header, where Home has it`, logo?.href === "#/home" && logo.x < 200 && logo.y < 120, logo);
        await page.locator("#logo").click();
        await page.getByRole("heading", { name: "Your speeches" }).waitFor({ timeout: 15000 });
        ok(`${label}: its logo leads Home`, true);
      }
      ok(`${label}: no page errors`, errors.length === 0, errors);
      await context.close();
    }
  } finally {
    await browser.close();
  }
}

if (process.env.PORT) await run(`http://127.0.0.1:${process.env.PORT}/`);
else await withApp(run);
process.exit(failed ? 1 : 0);
