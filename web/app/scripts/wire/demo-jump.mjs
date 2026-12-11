// In demo mode, tapping a later word mid-take moves the demo speaker there too, as a real speaker would: the words
// after it are heard, and the take isn't graded against speech that never came.
// Usage: node app/scripts/wire/demo-jump.mjs [chromium|webkit]   (starts its own dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const { chromium, webkit } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
let failed = 0;
const ok = (name, pass, detail = "") => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${name}${detail === "" ? "" : "  " + JSON.stringify(detail)}`); };
const target = 60;

await withApp(async base => {
  const browser = await engine.launch(launchOptions(engine));
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(base + "?demo");
  await page.waitForSelector("#script p", { timeout: 20000 }); await page.waitForTimeout(1000);
  await page.click("#rehearse");
  await page.waitForFunction(() => /Listening/.test(document.querySelector("#listening")?.textContent ?? ""), null, { timeout: 15000 });
  await page.waitForTimeout(3000);
  await page.locator(`#script [data-word-index="${target}"]`).click();
  await page.waitForTimeout(7000);
  const heard = await page.evaluate(target => [...document.querySelectorAll("#script .w.said")]
    .map(w => Number(w.dataset.wordIndex)).filter(i => i > target).length, target);
  ok("after a jump, the demo is heard from the tapped word on", heard >= 8, heard);
  // The words jumped past stay unsaid, and look it: marked as passed over, not as words still to come.
  const passed = await page.evaluate(target => {
    const before = [...document.querySelectorAll("#script .w.pending")].filter(w => Number(w.dataset.wordIndex) < target);
    return { unsaid: before.length, marked: before.filter(w => w.classList.contains("passed")).length,
      after: [...document.querySelectorAll("#script .w.passed")].filter(w => Number(w.dataset.wordIndex) >= target).length,
      // The mark is drawn, not only set: a visible line under the word.
      drawn: before.filter(w => { const line = getComputedStyle(w, "::after"); return line.content !== "none" && parseFloat(line.height) > 0; }).length };
  }, target);
  ok("the words jumped past are marked as passed over", passed.unsaid > 0 && passed.marked === passed.unsaid && passed.drawn === passed.unsaid && passed.after === 0, passed);
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => { const s = document.querySelector(".report-sheet"); return s && !s.hidden && !s.inert; }, null, { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(1500);
  const report = await page.locator(".report-sheet").innerText().catch(() => "");
  const reached = Number(/Reached\s*(\d+)%/.exec(report)?.[1] ?? -1);
  ok("the report's Reached follows the speaker past the jump", reached > target / 99 * 100, reached);
  ok("no page errors", errors.length === 0, errors);
  await browser.close();
});
console.log(failed ? `${failed} failed` : "all passed");
process.exitCode = failed ? 1 : 0;
