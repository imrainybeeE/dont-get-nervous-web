// A first load on slow or broken wifi: before the app's script runs the page already has the desk's colour (light and
// dark), a script that never arrives leads to "Still loading" with Reload after a few seconds, and Reload recovers.
// Usage: node app/scripts/wire/first-load.mjs [chromium|webkit]   (starts its own dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const { chromium, webkit } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
const out = process.env.SHOTS ?? "";
let failed = 0;
const ok = (name, pass, detail = "") => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${name}${detail === "" ? "" : "  " + JSON.stringify(detail)}`); };
const looks = page => page.evaluate(() => {
  const wait = document.querySelector(".boot-wait");
  return { background: getComputedStyle(document.body).backgroundColor, message: wait ? Number(getComputedStyle(wait).opacity) : undefined };
});

await withApp(async base => {
  const browser = await engine.launch(launchOptions(engine));
  for (const [scheme, desk] of [["light", "rgb(228, 232, 225)"], ["dark", "rgb(15, 17, 15)"]]) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: scheme });
    let blocked = true;
    await page.route(/\/src\/main\.tsx/, route => blocked ? route.abort() : route.continue());
    await page.goto(base + "#/home");
    await page.waitForTimeout(1500);
    const early = await looks(page);
    ok(`${scheme}: before the app runs, the page is the desk's colour, not white`, early.background === desk, early);
    ok(`${scheme}: and says nothing yet`, early.message === 0, early);
    await page.waitForTimeout(6000);
    const late = await looks(page);
    ok(`${scheme}: a script that never arrives leads to Still loading with Reload`, late.message === 1
      && await page.getByRole("link", { name: "Reload" }).isVisible(), late);
    if (out) await page.screenshot({ path: `${out}/first-load-${scheme}-${process.argv[2] ?? "chromium"}.png` });
    blocked = false;
    await page.getByRole("link", { name: "Reload" }).click();
    const recovered = await page.waitForSelector("#account", { timeout: 30000 }).then(() => true, () => false);
    ok(`${scheme}: Reload opens the app once the connection is back`, recovered && await page.locator(".boot-wait").count() === 0);
    await page.close();
  }
  await browser.close();
});
console.log(failed ? `${failed} failed` : "all passed");
process.exitCode = failed ? 1 : 0;
