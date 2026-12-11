// The More menu's sheets: Takes opens a take's report, which closes back to Takes; Script options saves and survives a reload.
import { createRequire } from "node:module";
import { launchOptions } from "../browsers.mjs";
const require = createRequire(new URL("../../../package.json", import.meta.url));
const { chromium, webkit } = require("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
const out = process.env.SHOTS ?? "";
const name = process.argv[2] ?? "chromium";
const browser = await engine.launch(launchOptions(engine));
const page = await browser.newPage({ viewport: { width: Number(process.env.W ?? 1440), height: Number(process.env.H ?? 900) }, colorScheme: process.env.DARK ? "dark" : "light" });
const errors = [];
page.on("pageerror", e => errors.push(e.message));
page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
const ok = (label, pass, detail = "") => console.log(`${pass ? "ok  " : "FAIL"} ${label}${detail ? "  " + detail : ""}`);
const openSheet = () => page.evaluate(() => {
  const s = [...document.querySelectorAll(".slab-sheet, .report-sheet")].find(e => !e.hidden && !e.inert);
  return s ? { label: s.getAttribute("aria-label"), text: s.textContent.replace(/\s+/g, " ").slice(0, 140) } : null;
});
const more = async item => { await page.click("#more"); await page.waitForTimeout(300); await page.getByRole("menuitem", { name: item }).click(); await page.waitForTimeout(700); };
await page.goto(`http://127.0.0.1:${process.env.PORT ?? 5420}/?demo`);
await page.waitForSelector("#script p", { timeout: 15000 });
await page.waitForTimeout(800);

await more("Takes");
let s = await openSheet();
ok("Takes opens, empty at first", s?.label === "Takes" && /No takes yet/.test(s.text), s?.text);
await page.keyboard.press("Escape"); await page.waitForTimeout(600);
ok("Escape closes Takes", !(await openSheet()));

await page.click("#rehearse"); await page.waitForTimeout(4000); await page.click("#rehearse");
await page.waitForTimeout(2500);
await page.keyboard.press("Escape"); await page.waitForTimeout(600);
await more("Takes");
s = await openSheet();
ok("Takes lists the new take", /1 take/.test(s?.text ?? ""), s?.text);
if (out) await page.screenshot({ path: `${out}/takes-${name}.png` });
await page.click(".slab-sheet .sheet-row");
await page.waitForTimeout(900);
s = await openSheet();
ok("a take opens its report", s?.label === "Take report" && /Take 1/.test(s.text), s?.text);
await page.keyboard.press("Escape"); await page.waitForTimeout(900);
s = await openSheet();
ok("closing a report opened from Takes goes back to Takes", s?.label === "Takes", s?.label);
ok("with focus on the take it came from", await page.evaluate(() => !!document.activeElement?.matches(".slab-sheet .sheet-row[data-take]")),
  await page.evaluate(() => document.activeElement?.className || document.activeElement?.tagName));
// Closing by the close button too: WebKit doesn't focus a clicked button, so nothing but Takes itself puts focus back.
await page.click(".slab-sheet:not([inert]) .sheet-row"); await page.waitForTimeout(900);
await page.getByRole("button", { name: "Close report" }).click(); await page.waitForTimeout(900);
ok("and after the close button, focus is on that take again", await page.evaluate(() => !!document.activeElement?.matches(".slab-sheet .sheet-row[data-take]")),
  await page.evaluate(() => document.activeElement?.getAttribute("aria-label") || document.activeElement?.className || document.activeElement?.tagName));
// Takes reopened from a report still hands focus back on close (to More, which opened it), not to the page.
await page.keyboard.press("Escape"); await page.waitForTimeout(900);
ok("closing Takes after a report leaves focus on More", await page.evaluate(() => document.activeElement?.id === "more"),
  await page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName));
await more("Takes"); await page.waitForTimeout(400);
await page.click(".slab-sheet:not([inert]) .sheet-row"); await page.waitForTimeout(900);
await page.getByRole("button", { name: "Delete this take" }).click(); await page.waitForTimeout(1200);
s = await openSheet();
const gone = await page.evaluate(() => ({ inSheet: !!document.activeElement?.closest(".slab-sheet:not([inert])"), on: document.activeElement?.getAttribute("aria-label") || document.activeElement?.tagName }));
ok("deleting a take from its report leaves Takes without it", s?.label === "Takes" && /No takes yet/.test(s.text), s?.text);
ok("and focus stays in Takes", gone.inSheet, JSON.stringify(gone));
await page.keyboard.press("Escape"); await page.waitForTimeout(600);

await more("Script options");
s = await openSheet();
ok("Script options opens", s?.label === "Script options", s?.text);
if (out) await page.screenshot({ path: `${out}/options-${name}.png`, fullPage: false });
await page.getByRole("radio", { name: "The meaning" }).click().catch(async () => page.getByRole("button", { name: "The meaning" }).click());
await page.waitForTimeout(500);
{
  const shrink = page.getByRole("slider", { name: "Clean runs before a word shrinks" }), vanish = page.getByRole("slider", { name: "Clean runs before a word disappears" });
  await vanish.focus(); await vanish.press("Home"); await shrink.focus(); await shrink.press("End"); await page.waitForTimeout(200);
  const values = { shrink: Number(await shrink.inputValue()), vanish: Number(await vanish.inputValue()) };
  ok("a word never disappears before it shrinks", values.vanish >= values.shrink && values.shrink === 6, values);
}
await page.getByRole("radio", { name: "Straight to gone" }).click().catch(async () => page.getByRole("button", { name: "Straight to gone" }).click());
await page.waitForTimeout(500);
const target = page.getByRole("slider", { name: "Target time" });
await target.focus(); for (let i = 0; i < 8; i++) await target.press("ArrowRight");
await page.waitForTimeout(800);
ok("first-letter slider hides for Straight to gone", !(await page.getByRole("slider", { name: "Clean runs before a word shrinks" }).count()));
await page.waitForTimeout(1500); // the slider saves 300 ms after the last move; storage writes can take a second on a busy machine
await page.reload(); await page.waitForSelector("#script p"); await page.waitForTimeout(800);
await more("Script options");
const saved = await page.evaluate(() => {
  const sheet = document.querySelector(".slab-sheet");
  const checked = [...sheet.querySelectorAll("[aria-checked='true'], [aria-pressed='true'], input:checked")].map(e => e.closest("label")?.textContent?.trim() || e.textContent?.trim() || e.value);
  const slider = [...sheet.querySelectorAll("input[type=range]")].map(i => i.getAttribute("aria-valuetext"));
  return { checked, slider };
});
ok("options survive a reload", saved.checked.some(t => /meaning/i.test(t)) && saved.checked.some(t => /Straight/i.test(t)) && saved.slider.includes("2 min"), JSON.stringify(saved));
ok("Use my defaults appears", (await page.getByRole("button", { name: "Use my defaults" }).count()) > 0);
// Measured in the page, from the click event to the slider showing the default (not Playwright's own waiting).
await page.evaluate(() => {
  const button = [...document.querySelectorAll(".slab-sheet button")].find(b => b.textContent === "Use my defaults");
  window.resetLatency = new Promise(resolve => button.addEventListener("click", () => {
    const at = performance.now();
    const poll = () => document.querySelector(".slab-sheet input[type=range]")?.getAttribute("aria-valuetext") === "No target"
      ? resolve(Math.round(performance.now() - at)) : requestAnimationFrame(poll);
    poll();
  }, { once: true }));
});
await page.getByRole("button", { name: "Use my defaults" }).first().click();
const latency = await page.evaluate(() => Promise.race([window.resetLatency, new Promise(r => setTimeout(() => r(-1), 3000))]));
ok("reset shows at once", latency >= 0 && latency < 200, `${latency} ms`);
const after = await page.evaluate(() => [...document.querySelectorAll(".slab-sheet input[type=range]")].map(i => i.getAttribute("aria-valuetext")));
ok("reset puts the target back", after[0] === "No target", JSON.stringify(after));

// Deleting a take from a report opened from Takes: its Undo notice doesn't cover the row that now has focus.
await page.keyboard.press("Escape"); await page.waitForTimeout(600);
for (let i = 0; i < 3; i++) {
  await page.click("#rehearse"); await page.waitForTimeout(4000); await page.click("#rehearse"); await page.waitForTimeout(2500);
  await page.keyboard.press("Escape"); await page.waitForTimeout(700);
}
await more("Takes"); await page.waitForTimeout(300);
await page.locator(".slab-sheet:not([inert]) .sheet-row").nth(1).click(); await page.waitForTimeout(900);
await page.getByRole("button", { name: "Delete this take" }).click(); await page.waitForTimeout(1500);
const clear = await page.evaluate(() => {
  const row = document.activeElement?.closest(".sheet-row")?.getBoundingClientRect(), notice = document.querySelector("#toast:not([hidden])")?.getBoundingClientRect();
  return { row: row && Math.round(row.bottom), notice: notice && Math.round(notice.top) };
});
ok("the deleted take's Undo notice leaves the focused row in view", clear.row !== undefined && clear.notice !== undefined && clear.row <= clear.notice, JSON.stringify(clear));
ok("no page errors", errors.length === 0, JSON.stringify(errors));
await browser.close();
