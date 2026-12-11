// Focus on Home when a card goes away by its own menu: after Delete or Archive (by keyboard), focus moves to the card now
// in its place, else the one before it, never to the page itself.
// Usage: node app/scripts/wire/home-focus.mjs [chromium|webkit]   (PORT=<port> reuses a running dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const { chromium, webkit } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
let failed = 0;
const ok = (name, pass, detail) => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${name}${pass || detail === undefined ? "" : "  " + JSON.stringify(detail)}`); };

async function run(base) {
  const browser = await engine.launch(launchOptions(engine));
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(base + "#/home");
    await page.waitForSelector("#account", { timeout: 20000 });
    for (const sample of ["English sample", "Malay sample", "Mandarin sample"]) {
      // An empty Home offers the samples itself; after that they're in New speech.
      if (!await page.getByRole("button", { name: sample }).count()) { await page.locator(".home-new").first().click(); await page.waitForTimeout(800); }
      await page.getByRole("button", { name: sample }).click();
      await page.waitForSelector("#script p", { timeout: 15000 });
      await page.goto(base + "#/home"); await page.waitForSelector(".home-card-slot", { timeout: 15000 }); await page.waitForTimeout(600);
    }
    const focused = () => page.evaluate(() => ({ card: document.activeElement?.matches(".home-document") ? document.activeElement.getAttribute("aria-label") : null,
      on: document.activeElement?.getAttribute("aria-label") || document.activeElement?.tagName }));
    const byMenu = async (index, item) => {
      const more = page.locator(".home-card-slot").nth(index).locator(".home-more");
      await more.focus(); await page.keyboard.press("Enter"); await page.waitForTimeout(300);
      await page.getByRole("menuitem", { name: item, exact: true }).focus(); await page.keyboard.press("Enter");
      await page.waitForTimeout(900);
    };
    const names = await page.locator(".home-card-slot .home-document").evaluateAll(cards => cards.map(card => card.getAttribute("aria-label")));
    await byMenu(0, "Delete");
    let now = await focused();
    ok("Delete from a card's menu moves focus to the card now in its place", now.card === names[1], now);
    const left = await page.locator(".home-card-slot .home-document").evaluateAll(cards => cards.map(card => card.getAttribute("aria-label")));
    await byMenu(left.length - 1, "Archive");
    now = await focused();
    ok("Archive of the last card moves focus to the one before it", now.card === left.at(-2), now);
    // The same with the pointer: the menu is opened and its item clicked, not pressed.
    const before = await page.locator(".home-card-slot:not([data-leaving]) .home-document").evaluateAll(cards => cards.map(card => card.getAttribute("aria-label")));
    const slot = page.locator(".home-card-slot:not([data-leaving])").first();
    await slot.hover(); await slot.locator(".home-more").click(); await page.waitForTimeout(400);
    await page.getByRole("menuitem", { name: "Delete", exact: true }).click(); await page.waitForTimeout(900);
    now = await focused();
    ok(before.length > 1 ? "Delete clicked in a card's menu moves focus to the card now in its place" : "Deleting the last card with the pointer moves focus to New speech",
      before.length > 1 ? now.card === before[1] : now.on === "New speech" || /home-new/.test(await page.evaluate(() => document.activeElement?.className ?? "")), now);
    ok("no page errors", errors.length === 0, errors);
  } finally { await browser.close(); }
}

if (process.env.PORT) await run(`http://127.0.0.1:${process.env.PORT}/`);
else await withApp(run);
console.log(failed ? `${failed} failed` : "all passed");
process.exitCode = failed ? 1 : 0;
