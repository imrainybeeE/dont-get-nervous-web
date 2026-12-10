import { createRequire } from "node:module";
import { launchOptions } from "../browsers.mjs";
const require = createRequire(new URL("../../../package.json", import.meta.url));
const { chromium, webkit } = require("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
const browser = await engine.launch(launchOptions(engine));
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", e => errors.push(e.message));
page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
const count = () => page.evaluate(() => ({ said: document.querySelectorAll("#script .w.said, #script .w.close").length, miss: document.querySelectorAll("#script .w.miss").length, pending: document.querySelectorAll("#script .w.pending").length, mode: document.querySelector("#app")?.dataset.mode ?? null, strip: !document.querySelector("#listening")?.hidden }));
await page.goto(`http://127.0.0.1:${process.env.PORT ?? 5420}/?demo`);
await page.waitForSelector("#script p", { timeout: 15000 }); await page.waitForTimeout(800);
await page.click("#rehearse");
await page.waitForTimeout(6000);
console.log("after 6s rehearsing", JSON.stringify(await count()));
await page.click("#rehearse");
await page.waitForTimeout(2500);
console.log("after Stop", JSON.stringify({ ...(await count()), toast: await page.textContent("#toast") }));
// Blackout (the take's report is open after Stop; B waits until it's closed)
await page.keyboard.press("Escape");
await page.waitForTimeout(600);
await page.keyboard.press("b");
await page.waitForTimeout(5000);
const bo = await page.evaluate(() => ({ scene: !!document.querySelector(".bo-scene"), text: document.querySelector(".bo-scene")?.textContent?.trim().slice(0, 80) }));
console.log("blackout running", JSON.stringify(bo));
await page.keyboard.press("Escape");
await page.waitForTimeout(3500);
console.log("after leaving blackout", JSON.stringify({ toast: await page.textContent("#toast"), inert: await page.evaluate(() => document.querySelector("#app")?.inert) }));
const takes = await page.evaluate(async () => {
  const names = (await indexedDB.databases()).map(d => d.name);
  const out = {};
  for (const name of names) {
    const db = await new Promise((resolve, reject) => { const r = indexedDB.open(name); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    if (db.objectStoreNames.contains("take")) out[name] = await new Promise(resolve => { const r = db.transaction("take").objectStore("take").count(); r.onsuccess = () => resolve(r.result); });
    db.close();
  }
  return out;
});
console.log("takes per database", JSON.stringify(takes));
console.log("errors:", JSON.stringify(errors));
await browser.close();
