// A long press on a Home card (Chromium touch through CDP) opens its menu clear of the finger, and lifting that finger
// activates nothing. A fresh tap on an item still works. Run at iPad portrait and landscape, phone and small phone.
// Usage: node app/scripts/wire/longpress.mjs   (PORT=<port> reuses a running dev server; otherwise starts its own)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const { chromium } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
const sizes = [["iPad portrait", 1024, 1366], ["iPad landscape", 1366, 1024], ["phone", 390, 844], ["small phone", 320, 568]];
let failed = 0;
const ok = (name, pass, detail) => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${name}${pass || detail === undefined ? "" : "  " + JSON.stringify(detail)}`); };

async function run(base) {
  const browser = await chromium.launch(launchOptions(chromium));
  try {
    for (const [name, width, height] of sizes) {
      const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: width < 700 });
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", e => errors.push(e.message));
      page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
      await page.goto(base + "#/home");
      await page.locator(".home-welcome").waitFor({ timeout: 15000 });
      await page.getByRole("button", { name: "English sample" }).click();
      await page.waitForFunction(() => location.hash.startsWith("#/doc/"), null, { timeout: 10000 });
      await page.evaluate(() => { location.hash = "#/home"; });
      await page.locator(".home-document").first().waitFor();
      for (let i = 0; i < 2; i++) {
        await page.locator(".home-more").first().tap();
        await page.getByRole("menuitem", { name: "Duplicate" }).tap();
        await page.waitForFunction(n => document.querySelectorAll(".home-document").length === n, i + 2);
      }
      for (let i = 0; i < 5 && await page.locator(".dgn-toast").count(); i++) {
        await page.getByRole("button", { name: "Dismiss notification" }).first().tap();
        await page.waitForTimeout(400);
      }
      const cdp = await context.newCDPSession(page);
      const titles = () => page.locator(".home-document-title").allTextContents();
      const before = await titles();
      for (let index = 0; index < before.length; index++) {
        const card = page.locator(".home-document").nth(index);
        await card.evaluate(element => element.scrollIntoView({ block: "center" }));
        await page.waitForTimeout(300);
        const box = await card.boundingBox();
        const x = Math.round(box.x + box.width / 2), y = Math.round(box.y + box.height * 0.6);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
        await page.waitForTimeout(800);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await page.waitForTimeout(500);
        const state = await page.evaluate(([x, y]) => {
          const menu = document.querySelector('[role="menu"]');
          const r = menu?.getBoundingClientRect();
          const finger = 20;
          return {
            open: !!menu,
            underFinger: !!r && x > r.left - finger && x < r.right + finger && y > r.top - finger && y < r.bottom + finger,
            inView: !!r && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
            renaming: !!document.querySelector(".home-rename"),
            hash: location.hash,
          };
        }, [x, y]);
        const label = `${name}: card ${index + 1}`;
        ok(`${label}: the long press opens the menu`, state.open, state);
        ok(`${label}: the menu opens clear of the finger and inside the screen`, state.open && !state.underFinger && state.inView, state);
        ok(`${label}: lifting the finger activates nothing`, !state.renaming && state.hash === "#/home" && JSON.stringify(await titles()) === JSON.stringify(before), { ...state, titles: await titles() });
        if (index === 0 && state.open) {
          await page.getByRole("menuitem", { name: "Rename" }).tap();
          await page.waitForTimeout(200);
          ok(`${label}: a fresh tap on an item still works`, await page.locator(".home-rename").count() === 1);
          await page.keyboard.press("Escape");
        } else if (state.open) {
          await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 2, y: 2 }] });
          await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        }
        await page.waitForTimeout(300);
      }
      ok(`${name}: no page errors`, errors.length === 0, errors);
      await context.close();
    }
  } finally { await browser.close(); }
}

if (process.env.PORT) await run(`http://127.0.0.1:${process.env.PORT}/`);
else await withApp(run);
if (failed) { console.log(`${failed} failed`); process.exitCode = 1; }
