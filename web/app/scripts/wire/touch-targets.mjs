// On a phone, the workspace's small controls answer a full 44 px touch: a tap just outside a control's visible edge,
// within that size, still reaches it.
// Usage: node app/scripts/wire/touch-targets.mjs [chromium|webkit]   (starts its own dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const { chromium, webkit } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
let failed = 0;
const ok = (name, pass, detail = "") => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${name}${detail === "" ? "" : "  " + JSON.stringify(detail)}`); };

await withApp(async base => {
  const browser = await engine.launch(launchOptions(engine));
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: engine === chromium });
  const page = await context.newPage();
  await page.goto(base + "?demo");
  await page.waitForSelector("#script p", { timeout: 20000 }); await page.waitForTimeout(1200);
  const reach = selector => page.evaluate(selector => {
    const el = document.querySelector(selector);
    if (!el) return { missing: true };
    const r = el.getBoundingClientRect(), y = r.top + r.height / 2, half = 22;
    const at = x => { const hit = document.elementFromPoint(x, y); return !!hit && (hit === el || el.contains(hit)); };
    return { size: [Math.round(r.width), Math.round(r.height)], left: at(r.left + r.width / 2 - half + 1), right: at(r.left + r.width / 2 + half - 1) };
  }, selector);
  await page.click("#toggle-sidebar"); await page.waitForTimeout(900);
  for (const [name, selector] of [["the account circle", "#app #account"], ["the sidebar's close button", "#close-sidebar"]]) {
    const result = await reach(selector);
    ok(`${name} answers a 44 px touch`, result.left && result.right, result);
  }
  await page.click("#close-sidebar"); await page.waitForTimeout(900);
  await page.click("#toggle-coach"); await page.waitForTimeout(900);
  for (const [name, selector] of [["the coach's close button", "#close-coach"], ["the coach avatar", "#coach-buddy"], ["Send", "#coach .send"]]) {
    const result = await reach(selector);
    ok(`${name} answers a 44 px touch`, result.left && result.right, result);
  }
  await browser.close();
});
console.log(failed ? `${failed} failed` : "all passed");
process.exitCode = failed ? 1 : 0;
