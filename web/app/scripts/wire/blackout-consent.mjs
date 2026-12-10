// WebKit, out of demo mode (no on-device recogniser): Blackout asks before using online speech, remembers the yes,
// and Settings shows it. Headless WebKit has no microphone, so the next message is the microphone one. The answers sit
// right under the question, not at the foot of the screen.
// Usage: node app/scripts/wire/blackout-consent.mjs   (starts its own dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
const require = createRequire(new URL("../../../package.json", import.meta.url));
const { webkit } = require("playwright");
await withApp(async base => {
const browser = await webkit.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = []; page.on("pageerror", e => errors.push(e.message));
await page.goto(base + "?demo"); await page.waitForSelector("#script p");
const hash = await page.evaluate(() => location.hash);
await page.goto(base + hash); await page.waitForSelector("#script p"); await page.waitForTimeout(800);
await page.keyboard.press("b"); await page.waitForTimeout(3500);
const buttons = () => page.$$eval(".bo-scene .bo-answer button", list => list.map(b => b.textContent.trim()));
const gap = () => page.evaluate(() => { const q = document.querySelector(".bo-status")?.getBoundingClientRect(), b = document.querySelector(".bo-answer button")?.getBoundingClientRect(); return q && b ? Math.round(b.top - q.bottom) : -1; });
const sceneText = () => page.evaluate(() => document.querySelector(".bo-scene .bo-status")?.textContent ?? "");
console.log(/Allow it\?/.test(await sceneText()) ? "ok   Blackout asks the same question as Rehearse" : "FAIL question: " + await sceneText());
console.log(JSON.stringify(await buttons()) === JSON.stringify(["Allow", "Don't allow"]) ? "ok   it offers Allow and Don't allow, nothing else" : "FAIL buttons: " + JSON.stringify(await buttons()));
const looks = await page.evaluate(() => [...document.querySelectorAll(".bo-answer button")].map(b => { const c = getComputedStyle(b); return c.color + "|" + c.backgroundColor; }));
console.log(looks.length === 2 && looks[0] !== looks[1] ? "ok   Allow stands out from Don't allow" : "FAIL Allow looks the same as Don't allow  " + JSON.stringify(looks));
if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + "/blackout-consent.png" });
const asked = await gap();
console.log(asked >= 0 && asked <= 32 ? `ok   the answers sit right under the question (${asked} px)` : `FAIL the answers are ${asked} px below the question`);
await page.locator(".bo-scene .bo-answer button", { hasText: /^Allow$/ }).click(); await page.waitForTimeout(2500);
const after = await sceneText();
console.log(/Allow it\?/.test(after) ? "FAIL still asking: " + after : "ok   the question is answered: " + after);
console.log(JSON.stringify(await buttons()) === JSON.stringify(["Try again"]) ? "ok   a refused microphone offers one Try again" : "FAIL buttons after: " + JSON.stringify(await buttons()));
console.log(await page.evaluate(() => getComputedStyle(document.querySelector(".bo-caret")).visibility) === "hidden" ? "ok   no caret under the message" : "FAIL caret shows under the message");
await page.keyboard.press("Escape"); await page.waitForTimeout(2000);
await page.goto(base + "#/settings/rehearsal"); await page.waitForTimeout(1500);
const checked = await page.evaluate(() => [...document.querySelectorAll("input:checked")].map(i => i.closest("label")?.textContent?.trim()));
console.log(checked.some(t => /Online/i.test(t ?? "")) ? "ok   Settings shows the choice: Online" : "FAIL settings: " + JSON.stringify(checked));
console.log("errors:", JSON.stringify(errors));
await browser.close();
});
