// In ?demo, a take is shown on Home as learning evidence: rehearse for a while, go Home, and the speech's card says how
// many words came from memory instead of "Not rehearsed yet".
// Usage: node app/scripts/wire/home-evidence.mjs [chromium|webkit]   (PORT=<port> reuses a running dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const { chromium, webkit } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
let failed = 0;
const ok = (name, pass, detail) => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${name}${pass || detail === undefined ? "" : "  " + JSON.stringify(detail)}`); };

async function run(base) {
  const browser = await engine.launch(launchOptions(engine));
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.goto(base + "?demo");
    await page.waitForSelector("#script p", { timeout: 60000 });
    await page.waitForTimeout(1000);
    await page.click("#rehearse");
    await page.waitForTimeout(12000);
    await page.click("#rehearse");
    await page.locator(".report-sheet").waitFor({ timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(1500);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(600);
    await page.evaluate(() => { location.hash = "#/home"; });
    await page.getByRole("heading", { name: "Your speeches" }).waitFor({ timeout: 15000 });
    await page.waitForFunction(() => document.querySelector(".home-document-evidence")?.textContent?.trim(), null, { timeout: 10000 }).catch(() => {});
    const line = (await page.locator(".home-document-evidence").first().textContent())?.trim();
    ok("the demo take shows on Home as words from memory", !!line && line !== "Not rehearsed yet" && /word/.test(line), line);
    ok("no page errors", errors.length === 0, errors);
  } finally {
    await browser.close();
  }
}

if (process.env.PORT) await run(`http://127.0.0.1:${process.env.PORT}/`);
else await withApp(run);
process.exit(failed ? 1 : 0);
