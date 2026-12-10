// The Han reading table downloads only when a script needs it: an English Home never requests it, and a Mandarin
// speech still opens and rehearses.
// Usage: node app/scripts/wire/han-table.mjs [chromium|webkit]   (starts its own dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const { chromium, webkit } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
let failed = 0;
const ok = (name, pass, detail = "") => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${name}${detail === "" ? "" : "  " + JSON.stringify(detail)}`); };

await withApp(async base => {
  const browser = await engine.launch(launchOptions(engine));
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [], tables = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("request", request => { if (/HanTable/.test(request.url())) tables.push(request.url()); });
  await page.goto(base + "#/home");
  await page.waitForSelector("#account", { timeout: 20000 });
  await page.getByRole("button", { name: "English sample" }).click();
  await page.waitForSelector("#script p", { timeout: 15000 }); await page.waitForTimeout(1500);
  ok("an English speech never requests the Han reading table", tables.length === 0, tables);
  await page.goto(base + "#/home"); await page.waitForSelector("#account", { timeout: 20000 }); await page.waitForTimeout(800);
  const hash = await page.evaluate(async () => {
    const { Backend } = await import("/src/backend/Backend.ts");
    const backend = await Backend.open();
    try {
      const doc = await backend.documents.create({ title: "演讲", body: "大家早上好。今天我想谈谈塑料。", language: "zh" });
      return `#/doc/${doc.id}/${doc.tabs[0].script.id}`;
    } finally { backend.close(); }
  });
  await page.goto(base + hash); await page.reload();
  await page.waitForSelector("#script p", { timeout: 15000 }); await page.waitForTimeout(1200);
  ok("a Mandarin speech opens", /大家早上好/.test(await page.locator("#script").innerText()));
  ok("having fetched the table", tables.length > 0);
  ok("no page errors", errors.length === 0, errors);
  await browser.close();
});
console.log(failed ? `${failed} failed` : "all passed");
process.exitCode = failed ? 1 : 0;
