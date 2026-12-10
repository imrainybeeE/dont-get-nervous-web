// The take report: opens after Rehearse (Stop) and after Blackout, shows a sentence in the script, Rehearse again.
import { createRequire } from "node:module";
import { launchOptions } from "../browsers.mjs";
const require = createRequire(new URL("../../../package.json", import.meta.url));
const { chromium, webkit } = require("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
const out = process.env.SHOTS ?? "";
const browser = await engine.launch(launchOptions(engine));
const page = await browser.newPage({ viewport: { width: Number(process.env.W ?? 1440), height: Number(process.env.H ?? 900) }, colorScheme: process.env.DARK ? "dark" : "light" });
const errors = [];
page.on("pageerror", e => errors.push(e.message));
page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
const ok = (name, pass, detail = "") => console.log(`${pass ? "ok  " : "FAIL"} ${name}${detail ? "  " + detail : ""}`);
const sheet = () => page.evaluate(() => {
  const s = document.querySelector(".report-sheet");
  return { present: !!s, open: !!s && !s.hidden && !s.inert, text: s?.textContent?.replace(/\s+/g, " ").slice(0, 160) ?? "" };
});
await page.goto(`http://127.0.0.1:${process.env.PORT ?? 5420}/?demo`);
await page.waitForSelector("#script p", { timeout: 15000 });
await page.waitForTimeout(800);

await page.click("#rehearse");
await page.waitForTimeout(5000);
await page.click("#rehearse");
await page.waitForFunction(() => { const s = document.querySelector(".report-sheet"); return s && !s.hidden; }, null, { timeout: 8000 }).catch(() => {});
await page.waitForTimeout(900);
let s = await sheet();
ok("report opens after Stop", s.open, s.text);
if (out) await page.screenshot({ path: `${out}/report-after-stop-${process.argv[2] ?? "chromium"}.png` });
ok("focus is on the report's close button", await page.evaluate(() => document.activeElement?.getAttribute("aria-label") === "Close report"));

await page.keyboard.press("r");
await page.waitForTimeout(400);
ok("R does nothing while the report is open", await page.evaluate(() => document.querySelector("#app")?.dataset.mode !== "rehearse"));

const trouble = await page.$(".report-sheet button.report-row");
if (trouble) {
  await trouble.click();
  await page.waitForTimeout(700);
  s = await sheet();
  const marked = await page.evaluate(() => !!CSS.highlights?.get("shown-sentence"));
  ok("a trouble spot closes the report and marks the sentence", !s.open && marked);
  if (out) await page.screenshot({ path: `${out}/report-show-sentence-${process.argv[2] ?? "chromium"}.png` });
} else {
  ok("trouble spot button found", false, "(selector guess; check the markup)");
}

// Reopen through a fresh take, then Escape closes it.
await page.click("#rehearse");
await page.waitForTimeout(4500);
await page.click("#rehearse");
await page.waitForFunction(() => { const s = document.querySelector(".report-sheet"); return s && !s.hidden && !s.inert; }, null, { timeout: 8000 }).catch(() => {});
await page.waitForTimeout(600);
await page.keyboard.press("Escape");
await page.waitForTimeout(700);
s = await sheet();
ok("Escape closes the report", !s.open);
ok("focus returns to the workspace", await page.evaluate(() => !!document.activeElement && document.activeElement !== document.body && !document.activeElement.closest(".report-sheet")));

// Rehearse again starts a new take.
await page.click("#rehearse");
await page.waitForTimeout(4500);
await page.click("#rehearse");
await page.waitForFunction(() => { const s = document.querySelector(".report-sheet"); return s && !s.hidden && !s.inert; }, null, { timeout: 8000 }).catch(() => {});
await page.waitForTimeout(600);
await page.getByRole("button", { name: "Rehearse again" }).click();
await page.waitForTimeout(1200);
ok("Rehearse again starts a take", await page.evaluate(() => document.querySelector("#app")?.dataset.mode === "rehearse"));
await page.click("#rehearse");
await page.waitForTimeout(2500);
await page.keyboard.press("Escape");
await page.waitForTimeout(700);

// Blackout fades back up onto the report.
await page.keyboard.press("b");
await page.waitForTimeout(5000);
await page.keyboard.press("Escape");
await page.waitForTimeout(3500);
s = await sheet();
ok("report opens after Blackout", s.open, s.text);
if (out) await page.screenshot({ path: `${out}/report-after-blackout-${process.argv[2] ?? "chromium"}.png` });

ok("no page errors", errors.length === 0, JSON.stringify(errors));
await browser.close();
