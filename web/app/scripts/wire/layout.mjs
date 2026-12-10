// Resizing the window keeps the panels the student chose: back at laptop width, the sidebar and coach are as they left them.
// Usage: node app/scripts/wire/layout.mjs [chromium|webkit]   (starts its own dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const { chromium, webkit } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
let failed = 0;
const ok = (name, pass, detail = "") => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${name}${detail === "" ? "" : "  " + JSON.stringify(detail)}`); };

await withApp(async base => {
  const browser = await engine.launch(launchOptions(engine));
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(base + "?demo");
  await page.waitForSelector("#script p", { timeout: 20000 });
  await page.waitForTimeout(1200);
  const panels = () => page.evaluate(() => ({
    sidebar: document.querySelector("#sidebar")?.getBoundingClientRect().width > 10,
    coach: document.querySelector("#coach")?.getBoundingClientRect().width > 10,
  }));
  const resize = async (width, height) => { await page.setViewportSize({ width, height }); await page.waitForTimeout(1200); };

  ok("a laptop opens with both panels", JSON.stringify(await panels()) === JSON.stringify({ sidebar: true, coach: true }), await panels());
  await page.click("#toggle-coach"); await page.waitForTimeout(1000);
  await resize(1000, 800);
  await resize(1440, 900);
  ok("after iPad width and back, the closed coach stays closed", JSON.stringify(await panels()) === JSON.stringify({ sidebar: true, coach: false }), await panels());
  await page.click("#toggle-coach"); await page.waitForTimeout(1000);
  await resize(390, 844);
  ok("a phone width closes both", JSON.stringify(await panels()) === JSON.stringify({ sidebar: false, coach: false }), await panels());
  await resize(1440, 900);
  ok("back at laptop width, both are open again", JSON.stringify(await panels()) === JSON.stringify({ sidebar: true, coach: true }), await panels());
  await browser.close();
});
console.log(failed ? `${failed} failed` : "all passed");
process.exitCode = failed ? 1 : 0;
