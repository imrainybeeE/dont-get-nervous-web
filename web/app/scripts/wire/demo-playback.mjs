// The demo says once that Rehearse plays a recorded take. A demo take's report says at once that demo takes have no recording; it never shows or announces
// "Loading the recording…" first.
// Usage: node app/scripts/wire/demo-playback.mjs [chromium|webkit]   (starts its own dev server)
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
  await page.addInitScript(() => {
    window.seen = new Set();
    new MutationObserver(() => {
      const text = document.querySelector(".report-sheet")?.textContent ?? "";
      if (/Loading the recording/.test(text)) window.seen.add("loading");
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  await page.goto(base + "?demo");
  await page.waitForSelector("#script p", { timeout: 20000 }); await page.waitForTimeout(1000);
  const hint = await page.evaluate(() => document.querySelector("#toast:not([hidden])")?.textContent ?? "");
  ok("the demo says Rehearse plays a recorded take and the microphone stays off", /Rehearse plays a recorded take/.test(hint) && /microphone/.test(hint), hint);
  await page.reload(); await page.waitForSelector("#script p", { timeout: 20000 }); await page.waitForTimeout(1000);
  ok("and says it once per visit", !(await page.evaluate(() => /recorded take/.test(document.querySelector("#toast:not([hidden])")?.textContent ?? ""))));
  await page.click("#rehearse");
  await page.waitForFunction(() => /Listening/.test(document.querySelector("#listening")?.textContent ?? ""), null, { timeout: 15000 });
  await page.waitForTimeout(4500);
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => { const s = document.querySelector(".report-sheet"); return s && !s.hidden && !s.inert; }, null, { timeout: 8000 });
  await page.waitForTimeout(1500);
  const text = await page.locator(".report-sheet").innerText();
  ok("the report says demo takes have no recording", /Demo takes have no recording/.test(text));
  ok("without saying it is loading one first", !(await page.evaluate(() => window.seen.has("loading"))));
  ok("no page errors", errors.length === 0, errors);
  await browser.close();
});
console.log(failed ? `${failed} failed` : "all passed");
process.exitCode = failed ? 1 : 0;
