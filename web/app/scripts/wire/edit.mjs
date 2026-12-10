import { createRequire } from "node:module";
import { launchOptions } from "../browsers.mjs";
const require = createRequire(new URL("../../../package.json", import.meta.url));
const { chromium, webkit } = require("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
const browser = await engine.launch(launchOptions(engine));
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = []; page.on("pageerror", e => errors.push(e.message)); page.on("console", m => { if (m.text().includes("EDITOR")) console.log("LOG", m.text()); });
const step = async (name, fn) => { try { console.log("ok  ", name, JSON.stringify(await fn())); } catch (e) { console.log("FAIL", name, e.message.split("\n")[0]); } };
await page.goto(`http://127.0.0.1:${process.env.PORT ?? 5420}/?demo`);
await page.waitForSelector("#script p"); await page.waitForTimeout(800);
// click right after "judges." in the first paragraph
const box = await page.evaluate(() => { const p = document.querySelector("#script p"); const r = document.createRange(); const t = p.firstChild; const i = t.textContent.indexOf("judges.") + "judges.".length; r.setStart(t, i); r.setEnd(t, i); const b = r.getBoundingClientRect(); return { x: b.left + 1, y: b.top + b.height / 2 }; });
await page.mouse.click(box.x, box.y);
await page.waitForSelector(".script-editor-field");
await step("editor opens at the click", () => page.evaluate(() => { const a = document.querySelector(".script-editor-field"); const s = getSelection(); return { focused: document.activeElement === a, before: s.focusNode.textContent.slice(Math.max(0, s.focusOffset - 12), s.focusOffset) }; }));
await page.keyboard.type(" Thank you for having me.");
await page.waitForTimeout(800);
await page.reload(); await page.waitForTimeout(2500);
await step("typing survives a reload (as a draft or saved)", () => page.evaluate(() => (document.querySelector(".script-editor-field")?.innerText ?? document.querySelector("#script p")?.textContent ?? "").includes("Thank you for having me")));
if (!(await page.$(".script-editor-field"))) { await page.click("#script p"); await page.waitForSelector(".script-editor-field"); }
await page.keyboard.press("End"); await page.keyboard.type(" Second edit.");
await page.keyboard.press("Escape"); await page.waitForSelector("#script .script-read p", { timeout: 5000 }).catch(() => {});
console.log(await page.evaluate(() => document.activeElement?.id) === "script" ? "ok   after Escape, focus stays on the script" : "FAIL focus after Escape: " + await page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName));
await step("Escape saves and shows the reading view", async () => ({ editor: !!(await page.$(".script-editor-field")), first: (await page.textContent("#script p")).slice(0, 120) }));
await page.reload(); await page.waitForSelector("#script p"); await page.waitForTimeout(800);
await step("saved text persists", async () => { const t = await page.textContent("#script"); return { thanks: t.includes("Thank you for having me"), second: t.includes("Second edit.") }; });
// R key while reading still rehearses
await page.click("#rehearse"); await page.waitForTimeout(1500);
await step("rehearse after edit uses new text", () => page.evaluate(() => ({ mode: document.querySelector("#app")?.dataset.mode, words: [...document.querySelectorAll("#script .w")].slice(0, 8).map(w => w.dataset.spoken).join(" ") })));
await page.click("#rehearse"); await page.waitForTimeout(1500);
// new empty tab: name it, then the editor appears without stealing focus
await page.click("#add-tab"); await page.waitForSelector("#tabs input");
await page.keyboard.type("Notes"); await page.waitForTimeout(700);
await step("rename keeps focus while the tab is created", () => page.evaluate(() => ({ active: document.activeElement?.tagName, value: document.activeElement?.value })));
await page.keyboard.press("Enter"); await page.waitForTimeout(900);
await step("empty tab shows the editor", async () => ({ editor: !!(await page.$(".script-editor-field")), tabs: await page.$$eval("#tabs .tab", e => e.map(x => x.textContent.trim())) }));
const focused = await page.evaluate(() => document.activeElement?.classList.contains("script-editor-field"));
console.log(focused ? "ok   typing after naming the tab goes into its script" : "FAIL focus after naming the tab: " + await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 80)));
console.log("errors:", JSON.stringify(errors));
await browser.close();
