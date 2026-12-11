// Drill a part: choose a sentence, drill it until clean twice in a row (demo speech), then the report opens. A full run
// after it is Take 3, and its trend chart, which leaves the drill out, still ends at Take 3.
// Usage: node app/scripts/wire/drill.mjs [chromium|webkit]   (starts its own dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const require = createRequire(new URL("../../../package.json", import.meta.url));
const { chromium, webkit } = require("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
const out = process.env.SHOTS ?? "";
const name = process.argv[2] ?? "chromium";
let failed = 0;
await withApp(async base => {
const browser = await engine.launch(launchOptions(engine));
const page = await browser.newPage({ viewport: { width: Number(process.env.W ?? 1440), height: Number(process.env.H ?? 900) }, colorScheme: process.env.DARK ? "dark" : "light" });
const errors = [];
page.on("pageerror", e => errors.push(e.message));
page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
const ok = (label, pass, detail = "") => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${label}${detail ? "  " + detail : ""}`); };
await page.goto(base + "?demo");
await page.waitForSelector("#script p", { timeout: 15000 });
await page.waitForTimeout(800);
// One take with the demo slip ("afternoon" for "morning"), so the drill has history to suggest from.
await page.click("#rehearse"); await page.waitForTimeout(4000); await page.click("#rehearse"); await page.waitForTimeout(2500);
await page.keyboard.press("Escape"); await page.waitForTimeout(600);
await page.click("#more"); await page.waitForTimeout(300);
await page.getByRole("menuitem", { name: "Drill a part" }).click();
await page.waitForTimeout(700);
const rows = page.locator(".slab-sheet .sheet-row");
ok("Drill lists parts", (await rows.count()) > 3, String(await rows.count()));
const suggested = await page.locator(".slab-sheet .sheet-row[aria-pressed=true]").textContent();
ok("the sentence that slipped is marked and suggested", /Good morning/.test(suggested ?? "") && /slip/.test(suggested ?? ""), suggested ?? "");
await page.locator(".slab-sheet .sheet-row", { hasText: "Today I want" }).click();
ok("picking a row moves the mark", /Today I want/.test(await page.locator(".slab-sheet .sheet-row[aria-pressed=true]").textContent() ?? ""));
await page.locator(".slab-sheet-footer label", { hasText: /^2$/ }).click();
if (out) await page.screenshot({ path: `${out}/drill-sheet-${name}.png` });
await page.evaluate(() => window.appDemo.toast("Your settings were saved on this device only."));
await page.waitForTimeout(700);
const clear = await page.evaluate(() => {
  const scroller = document.querySelector(".slab-sheet:not([hidden]) .slab-sheet-scroll");
  scroller.scrollTop = scroller.scrollHeight;
  const last = [...document.querySelectorAll(".slab-sheet:not([hidden]) .sheet-row")].at(-1).getBoundingClientRect();
  return { lastBottom: Math.round(last.bottom), noticeTop: Math.round(document.querySelector("#toast").getBoundingClientRect().top) };
});
ok("scrolled to the end, the last part clears a notice", clear.lastBottom <= clear.noticeTop, JSON.stringify(clear));
if (out) await page.screenshot({ path: `${out}/drill-notice-${name}.png` });
await page.getByRole("button", { name: "Drill this part" }).click();
await page.waitForTimeout(1500);
const live = await page.evaluate(() => ({ mode: document.querySelector("#app")?.dataset.mode, outside: document.querySelectorAll("#col .w-outside").length, inside: document.querySelectorAll("#col .w:not(.w-outside)").length, strip: document.querySelector("#listening .ls-word")?.textContent }));
ok("the drill runs with the rest of the script dimmed", live.mode === "rehearse" && live.outside > 0 && live.inside > 0, JSON.stringify(live));
const strips = new Set();
for (let i = 0; i < 40; i++) {
  strips.add(await page.evaluate(() => document.querySelector("#listening .ls-word")?.textContent));
  if (await page.evaluate(() => { const s = document.querySelector(".report-sheet"); return s && !s.hidden && !s.inert; })) break;
  await page.waitForTimeout(500);
}
if (out) await page.screenshot({ path: `${out}/drill-report-${name}.png` });
ok("the strip counts clean runs", [...strips].some(t => /clean/.test(t ?? "")), JSON.stringify([...strips]));
const report = await page.evaluate(() => { const s = document.querySelector(".report-sheet"); return s && !s.hidden && !s.inert ? s.textContent.replace(/\s+/g, " ").slice(0, 120) : null; });
ok("finishing the drill opens its report", !!report, report ?? "");
ok("a drill's report offers to drill again", await page.getByRole("button", { name: "Drill again" }).count() === 1);
await page.keyboard.press("Escape"); await page.waitForTimeout(600);
await page.click("#more"); await page.waitForTimeout(300);
await page.getByRole("menuitem", { name: "Takes" }).click(); await page.waitForTimeout(700);
ok("the drill is listed in Takes", /Drill/.test(await page.locator(".slab-sheet").textContent()));
await page.keyboard.press("Escape"); await page.waitForTimeout(600);
await page.click("#rehearse"); await page.waitForTimeout(4000); await page.click("#rehearse");
await page.waitForFunction(() => { const s = document.querySelector(".report-sheet"); return s && !s.hidden && !s.inert && s.querySelector(".report-take"); }, null, { timeout: 15000 }).catch(() => {});
const third = await page.evaluate(() => ({ header: document.querySelector(".report-sheet")?.textContent.match(/Take \d+/)?.[0], ends: [...document.querySelectorAll(".report-sheet .report-dates span")].map(s => s.textContent) }));
// Its trend is of full runs only: the drill and these short stopped takes add no points.
ok("the run after a drill is Take 3, and no stopped take makes a trend", third.header === "Take 3" && third.ends.length === 0, JSON.stringify(third));
ok("no page errors", errors.length === 0, JSON.stringify(errors));
await browser.close();
});
console.log(failed ? `${failed} failed` : "all passed");
process.exitCode = failed ? 1 : 0;
