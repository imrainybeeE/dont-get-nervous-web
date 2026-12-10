// A take stopped in its first seconds is a false start: it isn't kept, opens no report, and the notice says why.
// A take stopped later is kept as before. Blackout, which ends by its own path, follows the same rule.
// Usage: node app/scripts/wire/false-start.mjs [chromium|webkit]   (starts its own dev server)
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
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(base + "?demo");
  await page.waitForSelector("#script p", { timeout: 20000 }); await page.waitForTimeout(1000);
  const reportOpen = () => page.evaluate(() => { const s = document.querySelector(".report-sheet"); return !!s && !s.hidden && !s.inert; });

  await page.click("#rehearse");
  await page.waitForFunction(() => /Listening/.test(document.querySelector("#listening")?.textContent ?? ""), null, { timeout: 15000 });
  await page.waitForFunction(() => document.querySelectorAll("#script .w.said").length > 0, null, { timeout: 5000 });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(1500);
  const toast = await page.locator("#toast").innerText().catch(() => "");
  ok("a take stopped at once isn't kept, and says why", /too short to keep/.test(toast), toast);
  ok("and opens no report", !(await reportOpen()));

  await page.click("#rehearse");
  await page.waitForFunction(() => /Listening/.test(document.querySelector("#listening")?.textContent ?? ""), null, { timeout: 15000 });
  await page.waitForTimeout(4500);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(2000);
  ok("a take stopped after a few seconds is kept and opens its report", await reportOpen());
  await page.keyboard.press("Escape"); await page.waitForTimeout(800);

  // Blackout ends by its own path; a Blackout left in its first seconds is a false start too.
  await page.mouse.move(720, 450);
  await page.keyboard.press("b");
  await page.waitForSelector(".bo-scene", { timeout: 5000 });
  await page.waitForTimeout(1800);
  await page.keyboard.press("Escape");
  await page.waitForSelector(".bo-scene", { state: "detached", timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(1200);
  const blackoutToast = await page.locator("#toast").innerText().catch(() => "");
  ok("a Blackout left in its first seconds isn't kept, and says why", /too short to keep/.test(blackoutToast), blackoutToast);
  ok("and opens no report", !(await reportOpen()));
  // Nothing opens in its place, so focus goes back to what opened Blackout, or to the Blackout button; never the page.
  const after = await page.evaluate(() => document.activeElement && document.activeElement !== document.body ? (document.activeElement.id || document.activeElement.getAttribute("aria-label") || document.activeElement.tagName) : "body");
  ok("and focus isn't left on the page", after !== "body", after);
  ok("no page errors", errors.length === 0, errors);
  await browser.close();
});
console.log(failed ? `${failed} failed` : "all passed");
process.exitCode = failed ? 1 : 0;
