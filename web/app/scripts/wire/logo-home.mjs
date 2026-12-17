// The logo keeps working after a round trip: Home, back into the speech, and Home again. Home and the workspace each
// have a logo, and a shared animation once left the returning one frozen shut, so neither hover nor a click worked.
// Usage: node app/scripts/wire/logo-home.mjs [chromium|webkit]   (starts its own dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const { chromium, webkit } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
let failed = 0;
const ok = (label, pass, detail = "") => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${label}${detail ? "  " + detail : ""}`); };

await withApp(async base => {
  const browser = await engine.launch(launchOptions(engine));
  {
    const page = await browser.newPage({ viewport: { width: 1180, height: 820 } });
    await page.goto(base + "?demo");
    await page.waitForSelector("#script p", { timeout: 60000 });
    await page.waitForTimeout(1200);
    await page.focus("#logo");
    await page.waitForTimeout(400);
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => location.hash === "#/home", null, { timeout: 3000 }).catch(() => {});
    ok("Enter on the focused logo goes Home", await page.evaluate(() => location.hash) === "#/home");
    await page.close();
  }
  // Home, back into the same speech, and Home again: the logo must still open on hover and go Home after the round trip.
  for (let round = 1; round <= 3; round++) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(base + "?demo");
    await page.waitForSelector("#script p", { timeout: 60000 });
    const trips = [];
    for (let trip = 0; trip < 3; trip++) {
      await page.waitForTimeout(900);
      const box = await page.locator("#logo").boundingBox();
      await page.mouse.move(box.x + 10, box.y + box.height / 2, { steps: 4 });
      await page.waitForTimeout(500);
      const open = await page.evaluate(() => Number(getComputedStyle(document.querySelector("#logo").parentElement).getPropertyValue("--logo") || getComputedStyle(document.querySelector("#logo")).getPropertyValue("--logo") || 0));
      await page.mouse.click(box.x + 10, box.y + box.height / 2);
      const home = await page.waitForFunction(() => location.hash === "#/home", null, { timeout: 3000 }).then(() => true, () => false);
      trips.push(`${open > .5 ? "opened" : "closed"}/${home ? "home" : "stayed"}`);
      if (!home) break;
      await page.waitForTimeout(900);
      await page.locator(".home-card-slot").first().click();
      await page.waitForSelector("#script p", { timeout: 15000 }).catch(() => {});
      await page.mouse.move(700, 600);
    }
    ok(`round ${round}: the logo opens and goes Home after coming back into the speech`, trips.length === 3 && trips.every(t => t === "opened/home"), trips.join(" "));
    await page.close();
  }
  // The account circle's menu shares the logo's round trip: it must still open and close in the speech it came back to.
  {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(base + "?demo");
    await page.waitForSelector("#script p", { timeout: 60000 });
    for (let trip = 0; trip < 2; trip++) {
      await page.waitForTimeout(900);
      await page.click("#logo");
      await page.waitForFunction(() => location.hash === "#/home");
      await page.waitForTimeout(900);
      await page.locator(".home-card-slot").first().click();
      await page.waitForSelector("#script p");
    }
    await page.waitForTimeout(1200);
    const shown = () => page.evaluate(() => { const menu = document.querySelector("#account-menu"); return !!menu && !menu.hidden && getComputedStyle(menu).visibility !== "hidden" && Number(getComputedStyle(menu).opacity) > .5; });
    await page.click("#account");
    await page.waitForTimeout(900);
    const opened = await shown();
    await page.keyboard.press("Escape");
    await page.waitForTimeout(900);
    const closed = !(await shown());
    ok("after two round trips the account menu opens and closes", opened && closed, JSON.stringify({ opened, closed }));
    await page.close();
  }
  await browser.close();
});
if (failed) process.exitCode = 1;
