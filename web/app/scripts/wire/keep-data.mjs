// Settings → Account and sync → Keep my data on this device: when the browser says no (a fresh headless profile does),
// the screen says so in plain words instead of staying the same.
// Usage: node app/scripts/wire/keep-data.mjs [chromium|webkit]   (PORT=<port> reuses a running dev server)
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
    await page.goto(base + "#/settings/account");
    const keep = page.getByRole("button", { name: "Keep my data on this device" });
    await keep.waitFor({ timeout: 15000 }).catch(() => {});
    if (!(await keep.count())) { console.log("skip  this browser already keeps the data (or offers Add to Home Screen instead)"); return; }
    const granted = await page.evaluate(async () => !!(await navigator.storage?.persist?.()));
    if (granted) { console.log("skip  this browser grants persistent storage here"); return; }
    await keep.click();
    const status = page.getByRole("status").filter({ hasText: /said no/ });
    await status.waitFor({ timeout: 5000 }).catch(() => {});
    ok("a refusal is said in plain words", await status.count() === 1, await page.locator(".settings-content").innerText());
    ok("no page errors", errors.length === 0, errors);
  } finally {
    await browser.close();
  }
}

if (process.env.PORT) await run(`http://127.0.0.1:${process.env.PORT}/`);
else await withApp(run);
process.exit(failed ? 1 : 0);
