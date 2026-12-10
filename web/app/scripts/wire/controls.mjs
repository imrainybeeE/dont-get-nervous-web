// Rehearsal controls: Space and the strip's button pause and resume (never pressing Stop), H gives a hint,
// and tapping a word carries on from there. With every word showing, H says the next word is already there.
// Usage: node app/scripts/wire/controls.mjs [chromium|webkit]   (starts its own dev server)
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
const strip = () => page.evaluate(() => ({
  mode: document.querySelector("#app")?.dataset.mode ?? null,
  word: document.querySelector("#listening .ls-word")?.textContent,
  time: document.querySelector("#listening .time")?.textContent,
  pause: document.querySelector("#pause")?.getAttribute("aria-label"),
  said: document.querySelectorAll("#col .w.said, #col .w.close").length,
}));
await page.goto(base + "?demo");
await page.waitForSelector("#script p", { timeout: 15000 });
await page.waitForTimeout(800);

// Hints only apply to faded words: start every word as its first letter (Script options, "Clean runs before a word shrinks" at 0).
await page.click("#more"); await page.waitForTimeout(300);
await page.getByRole("menuitem", { name: "Script options" }).click(); await page.waitForTimeout(700);
const firstLetter = page.getByRole("slider", { name: "Clean runs before a word shrinks" });
await firstLetter.focus(); await firstLetter.press("Home");
await page.waitForTimeout(1200);
await page.keyboard.press("Escape"); await page.waitForTimeout(600);

await page.click("#rehearse");
await page.waitForTimeout(2200);
await page.focus("#rehearse"); // Space must pause even with Stop focused, never press it
await page.keyboard.press(" ");
await page.waitForTimeout(500);
let a = await strip();
ok("Space pauses without stopping the take", a.mode === "rehearse" && a.word === "Paused" && a.pause === "Resume", JSON.stringify(a));
if (out) await page.screenshot({ path: `${out}/paused-${name}.png` });
await page.waitForTimeout(2200);
let b = await strip();
ok("the clock and the words hold while paused", b.time === a.time && b.said === a.said, `${a.time}/${b.time} ${a.said}/${b.said}`);
await page.keyboard.press("h"); await page.waitForTimeout(150);
const pausedHint = await strip();
ok("H while paused says hints come back on resume", /resume/i.test(pausedHint.word ?? ""), JSON.stringify(pausedHint));
await page.waitForTimeout(1800);
ok("then the strip says Paused again", (await strip()).word === "Paused");
await page.keyboard.press(" ");
await page.waitForTimeout(2500);
let c = await strip();
ok("Space resumes", c.mode === "rehearse" && c.word === "Listening" && c.pause === "Pause" && c.time !== b.time, JSON.stringify(c));
await page.click("#pause");
await page.waitForTimeout(400);
ok("the strip's button pauses", (await strip()).word === "Paused");
await page.click("#pause");
await page.waitForTimeout(400);
ok("and resumes", (await strip()).word === "Listening");

await page.keyboard.press("h");
await page.waitForTimeout(400);
const hinted = await page.evaluate(() => document.querySelectorAll('#col .w[data-hinted="true"]').length);
ok("H shows a hint", hinted > 0, String(hinted));

const before = await page.evaluate(() => document.querySelector("#col .w.live")?.dataset.wordIndex);
const target = await page.evaluate(() => {
  const words = [...document.querySelectorAll("#col .w.pending")];
  return words.at(Math.floor(words.length / 2))?.dataset.wordIndex;
});
await page.click(`#col .w[data-word-index="${target}"]`);
await page.waitForTimeout(600);
const live = await page.evaluate(() => Number(document.querySelector("#col .w.live")?.dataset.wordIndex ?? -1));
ok("tapping a word carries on from there", live >= Number(target), `before ${before}, tapped ${target}, now ${live}`);

await page.keyboard.press("Escape");
await page.waitForTimeout(2500);
ok("Escape still stops and saves", (await strip()).mode !== "rehearse");

// A fresh browser, where nothing has faded yet: H has nothing to show, and says why.
await page.close();
const fresh = await browser.newPage({ viewport: { width: 1440, height: 900 } });
fresh.on("pageerror", e => errors.push(e.message));
await fresh.goto(base + "?demo");
await fresh.waitForSelector("#script p", { timeout: 15000 });
await fresh.waitForTimeout(800);
await fresh.click("#rehearse");
// The strip's markup reads "Listening" before any take, so wait for this take's "Starting" first.
await fresh.waitForFunction(() => document.querySelector("#listening .ls-word")?.textContent === "Starting", null, { timeout: 10000 });
await fresh.waitForFunction(() => document.querySelector("#listening .ls-word")?.textContent === "Listening", null, { timeout: 20000 });
await fresh.waitForTimeout(400);
await fresh.keyboard.press("h");
// The announcer writes on the next frame; later "Missed" lines replace it, so it's read soon after.
await fresh.waitForTimeout(150);
const note = await fresh.evaluate(() => ({ strip: document.querySelector("#listening .ls-word")?.textContent, said: document.querySelector("#announce")?.textContent }));
ok("with every word showing, H says the next word is already there", /already showing/.test(note.strip ?? "") && /already showing/.test(note.said ?? ""), JSON.stringify(note));
await fresh.waitForTimeout(1800);
ok("and the strip goes back to listening", /Listening/.test(await fresh.evaluate(() => document.querySelector("#listening .ls-word")?.textContent ?? "")));
ok("no page errors", errors.length === 0, JSON.stringify(errors));
await browser.close();
});
console.log(failed ? `${failed} failed` : "all passed");
process.exitCode = failed ? 1 : 0;
