// Quick look while iterating: screenshots the stage (or page) and prints console errors and the GPU renderer.
//   node app/prototypes/blob-v2/probe.mjs [query] [--page] [--out file.png] [--wait ms] [--js "code run before the shot"] [--print "expression to log"]
import { parseArgs } from "node:util";
import { chromium } from "playwright";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { page: { type: "boolean" }, out: { type: "string" }, wait: { type: "string", default: "1200" }, js: { type: "string" }, print: { type: "string" } },
});
const query = positionals[0] ?? "";
const url = `http://localhost:5193/prototypes/blob-v2/index.html?${values.page ? "" : "stage=1&"}${query}`;
const browser = await chromium.launch({ args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
try {
  const page = await browser.newPage({ viewport: values.page ? { width: 1440, height: 1000 } : { width: 900, height: 900 }, deviceScaleFactor: 2 });
  page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") console.log(`[${m.type()}]`, m.text()); });
  page.on("pageerror", (e) => console.log("[pageerror]", e.message));
  // A dev-server reload right after an edit can wipe the page mid-probe; try once more.
  for (let attempt = 0; ; attempt++) {
    try {
      await page.goto(url, { waitUntil: "load" });
      await page.evaluate(() => window.liquid?.ready);
      break;
    } catch (e) {
      if (attempt) throw e;
      await page.waitForTimeout(1500);
    }
  }
  if (values.js) await page.evaluate(values.js);
  await page.waitForTimeout(Number(values.wait));
  const out = values.out ?? "/tmp/liquid-probe.png";
  await page.screenshot({ path: out, fullPage: !!values.page });
  console.log(JSON.stringify(await page.evaluate(() => window.liquid?.stats())));
  if (values.print) console.log(JSON.stringify(await page.evaluate(values.print)));
  console.log(out);
} finally {
  await browser.close();
}
