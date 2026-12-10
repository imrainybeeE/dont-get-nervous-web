// Typing is never lost: reloading the page a moment after the last key, before the draft is staged, still brings
// the typing back (as a draft, with the editor open). Run in Chromium and WebKit.
import { createRequire } from "node:module";
import { launchOptions } from "../browsers.mjs";
const require = createRequire(new URL("../../../package.json", import.meta.url));
const { chromium, webkit } = require("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
const ok = (label, pass, detail = "") => console.log(`${pass ? "ok  " : "FAIL"} ${label}${detail ? "  " + detail : ""}`);
const browser = await engine.launch(launchOptions(engine));
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", e => errors.push(e.message));
const text = () => page.evaluate(() => document.querySelector(".script-editor-field")?.innerText ?? document.querySelector("#script")?.textContent ?? "");
await page.goto(`http://127.0.0.1:${process.env.PORT ?? 5420}/?demo`);
await page.waitForSelector("#script p", { timeout: 15000 });
await page.waitForTimeout(800);

for (const [label, delay] of [["150 ms", 150], ["right away", 0]]) {
  const words = ` Kept ${label.replace(/\W/g, "")} words.`;
  await page.click("#script .script-read p");
  await page.waitForSelector(".script-editor-field");
  await page.keyboard.press("End");
  await page.keyboard.type(words, { delay: 5 });
  if (delay) await page.waitForTimeout(delay);
  await page.reload();
  await page.waitForSelector("#script", { timeout: 15000 });
  // The kept typing is staged as a draft on open; give a busy machine a few seconds.
  for (let waited = 0; waited < 6000 && !((await text()).includes(words.trim()) && await page.locator(".script-editor-field").count()); waited += 200) await page.waitForTimeout(200);
  ok(`typing from ${label} before a reload comes back`, (await text()).includes(words.trim()), JSON.stringify((await text()).slice(-80)));
  ok("as a draft with the editor open", await page.locator(".script-editor-field").count() === 1);
  await page.keyboard.press("Escape");
  // Leaving saves first; right after a reload the page can take a few seconds.
  await page.waitForSelector("#script .script-read p", { timeout: 10000 }).catch(() => {});
  ok("leaving the editor saves and shows the script", await page.locator(".script-editor-field").count() === 0);
}
await page.reload();
await page.waitForSelector("#script p", { timeout: 15000 });
await page.waitForTimeout(1500);
ok("after leaving the editor the typing is saved in the script", /Kept150mswords\.[\s\S]*Keptrightawaywords\.|Keptrightawaywords\.[\s\S]*Kept150mswords\./.test((await text()).replace(/ (?=\w+ words)/g, "")) || ((await text()).includes("Kept 150ms words.") && (await text()).includes("Kept rightaway words.")));
ok("no kept typing is left behind", await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith("dgn:typing:")).length) === 0);
ok("no page errors", errors.length === 0, JSON.stringify(errors));
await browser.close();
