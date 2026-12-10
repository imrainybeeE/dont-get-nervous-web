// Entering the editor must not move the script's line breaks: the words that end each line of the first paragraph are
// the same reading and editing. Usage: node app/scripts/wire/rewrap.mjs [chromium|webkit]   (starts its own dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const { chromium, webkit } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
let failed = 0;
const ok = (name, pass, detail = "") => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${name}${detail === "" ? "" : "  " + JSON.stringify(detail)}`); };
// The last word of each visual line, read from where the words actually sit.
const lineEnds = (page, selector) => page.evaluate(sel => {
  const root = document.querySelector(sel);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const words = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    for (const m of node.textContent.matchAll(/\S+/g)) {
      const r = document.createRange(); r.setStart(node, m.index); r.setEnd(node, m.index + m[0].length);
      const box = r.getClientRects()[0]; if (box) words.push({ text: m[0], top: Math.round(box.top) });
    }
  }
  const ends = [];
  words.forEach((w, i) => { if (!words[i + 1] || Math.abs(words[i + 1].top - w.top) > 4) ends.push(w.text); });
  return ends;
}, selector);

await withApp(async base => {
  const browser = await engine.launch(launchOptions(engine));
  for (const width of [1440, 1024, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await page.goto(base + "?demo"); await page.waitForSelector("#script p", { timeout: 20000 }); await page.waitForTimeout(1200);
    const reading = await lineEnds(page, "#col p");
    await page.click("#col p", { position: { x: 5, y: 5 } }); await page.waitForTimeout(800);
    const first = await page.evaluate(() => { const l = document.querySelector(".script-editor-field .ed-text, .script-editor-field .ed-line:not(.ed-heading):not(.ed-blank)"); l?.setAttribute("data-probe", ""); return !!l; });
    const editing = first ? await lineEnds(page, "[data-probe]") : [];
    ok(`at ${width} px, editing keeps the first paragraph's line breaks`, JSON.stringify(reading) === JSON.stringify(editing), { reading, editing });
    await page.close();
  }
  await browser.close();
});
console.log(failed ? `${failed} failed` : "all passed");
process.exitCode = failed ? 1 : 0;
