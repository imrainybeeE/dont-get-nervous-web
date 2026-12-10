// Samples the final's line state (words, caret, live cursor) over time, for debugging layout against the session.
//   node app/prototypes/blackout-final/probe.mjs <url> <fromMs> <toMs> <stepMs>
import { chromium } from "playwright";
const [url, from, to, step] = [process.argv[2], ...process.argv.slice(3).map(Number)];
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on("pageerror", (e) => console.log("pageerror:", e.message));
await page.goto(url); await page.waitForTimeout(400);
const t0 = Date.now();
await page.evaluate("window.startDemo()");
await page.waitForTimeout(from);
while (Date.now() - t0 < to) {
  console.log(String(Date.now() - t0).padStart(6), await page.evaluate(() => {
    const s = window.blackout.session;
    const caret = document.getElementById("caret").style.transform;
    const words = [...document.querySelectorAll("#track .w")].slice(-4).map((w) => `${w.textContent}@${w.offsetLeft}+${w.offsetWidth}${w.className.replace("w", "")}`);
    return `live=${s?.liveCursor} caret=${caret.match(/\(([-\d.]+)px/)?.[1]} ${words.join(" ")}`;
  }));
  await page.waitForTimeout(step);
}
await browser.close();
