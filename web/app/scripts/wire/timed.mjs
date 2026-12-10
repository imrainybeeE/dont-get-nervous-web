// A target time set in Script options makes the next take a timed run: the strip shows the target and the pace (a phone,
// the pace alone), the report compares against it, and Takes calls it a timed run. Clearing the target makes takes full
// runs again.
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
const options = async () => { await page.click("#more"); await page.waitForTimeout(300); await page.getByRole("menuitem", { name: "Script options" }).click(); await page.waitForTimeout(700); };
// What the strip shows (rendered text, so a visually hidden part doesn't count).
const strip = () => page.evaluate(() => {
  const pace = document.querySelector("#listening .ls-pace");
  const time = document.querySelector("#listening .time");
  return { time: time?.offsetWidth ? time.innerText : null, pace: !pace || pace.hidden || !pace.offsetWidth || pace.offsetWidth < 2 ? null : pace.innerText };
});
const phone = Number(process.env.W ?? 1440) <= 700;
const reportText = () => page.evaluate(() => { const s = document.querySelector(".report-sheet"); return s && !s.hidden && !s.inert ? s.textContent.replace(/\s+/g, " ") : ""; });
await page.goto(`http://127.0.0.1:${process.env.PORT ?? 5420}/?demo`);
await page.waitForSelector("#script p", { timeout: 15000 });
await page.waitForTimeout(800);

await options();
const target = page.getByRole("slider", { name: "Target time" });
await target.focus(); await target.press("ArrowRight"); await target.press("ArrowRight");
await page.waitForTimeout(1200);
await page.keyboard.press("Escape"); await page.waitForTimeout(800);

await page.click("#rehearse");
await page.waitForTimeout(3500);
const live = await strip();
const gap = await page.evaluate(() => document.querySelector("#toolbar").getBoundingClientRect().left - document.querySelector("#listening").getBoundingClientRect().right);
ok("the strip stays clear of Stop", gap >= 8, `${gap.toFixed(1)} px`);
if (phone) ok("a phone shows the time without the target, to make room for the pace", !/of/.test(live.time ?? ""), JSON.stringify(live));
else ok("the strip shows the target", /of 0:30/.test(live.time ?? ""), JSON.stringify(live));
ok("and the pace", /ahead|behind|On pace/.test(live.pace ?? ""), JSON.stringify(live));
// The longest pace and clock the strip shows must still clear Stop.
const widest = await page.evaluate(() => {
  document.querySelector("#listening .ls-pace").textContent = "12 s behind";
  const clock = document.querySelector("#listening .time");
  clock.firstChild.textContent = "10:59";
  return document.querySelector("#toolbar").getBoundingClientRect().left - document.querySelector("#listening").getBoundingClientRect().right;
});
ok("the widest pace and clock stay clear of Stop", widest >= 8, `${widest.toFixed(1)} px`);
if (out) await page.screenshot({ path: `${out}/timed-${name}.png` });
await page.click("#rehearse");
await page.waitForTimeout(2500);
const report = await reportText();
ok("the report compares with the target", /under your target|over your target|On your target|no time against your target/.test(report), report.slice(0, 140));
await page.keyboard.press("Escape"); await page.waitForTimeout(500);
await page.click("#more"); await page.waitForTimeout(300);
await page.getByRole("menuitem", { name: "Takes" }).click(); await page.waitForTimeout(800);
ok("Takes calls it a timed run", /Timed run/.test(await page.locator(".slab-sheet").textContent()));
await page.keyboard.press("Escape"); await page.waitForTimeout(500);

await options();
await target.focus(); await target.press("Home");
await page.waitForTimeout(1200);
await page.keyboard.press("Escape"); await page.waitForTimeout(800);
await page.click("#rehearse");
await page.waitForTimeout(2500);
const plain = await strip();
ok("without a target the strip shows only the time", plain.pace === null && /^\d+:\d\d$/.test(plain.time ?? ""), JSON.stringify(plain));
await page.click("#rehearse");
await page.waitForTimeout(2500);
ok("and the report has no target line", !/your target/.test(await reportText()));
ok("no page errors", errors.length === 0, JSON.stringify(errors));
await browser.close();
