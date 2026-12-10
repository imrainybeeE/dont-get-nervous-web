// Take sounds: with Sounds on, words tick and misses thud in Rehearse and Blackout; with it off, nothing plays.
// Counts the pitches scheduled on Web Audio (the tick is ~880 Hz, the miss 200 Hz).
import { createRequire } from "node:module";
const require = createRequire(new URL("../../../package.json", import.meta.url));
const { chromium } = require("playwright");
const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
for (const on of [true, false]) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript(on => {
    try { localStorage.setItem("dgn.appearance", JSON.stringify({ sounds: on })); } catch {}
    window.tones = [];
    const set = AudioParam.prototype.setValueAtTime;
    AudioParam.prototype.setValueAtTime = function (value, time) { if (value > 20) window.tones.push(Math.round(value)); return set.call(this, value, time); };
  }, on);
  const page = await context.newPage();
  const errors = []; page.on("pageerror", e => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${process.env.PORT ?? 5420}/?demo`); await page.waitForSelector("#script p"); await page.waitForTimeout(800);
  await page.click("#rehearse"); await page.waitForTimeout(3500); await page.click("#rehearse"); await page.waitForTimeout(2000);
  await page.keyboard.press("Escape"); await page.waitForTimeout(500);
  await page.keyboard.press("b"); await page.waitForTimeout(4000); await page.keyboard.press("Escape"); await page.waitForTimeout(2500);
  const tones = await page.evaluate(() => window.tones);
  const ticks = tones.filter(f => f > 700 && f < 1000).length, thuds = tones.filter(f => f === 200).length;
  console.log(`sounds ${on}: ${tones.length} tones (${ticks} word ticks, ${thuds} miss thuds); errors ${JSON.stringify(errors)}`);
  await context.close();
}
await browser.close();
