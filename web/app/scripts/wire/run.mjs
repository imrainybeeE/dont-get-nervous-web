// Runs wire checks against a server of their own: node app/scripts/wire/run.mjs <engine> <name> [name…]
// (the checks that read PORT otherwise expect a long-running dev server).
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";

const [engine = "chromium", ...names] = process.argv.slice(2);
let failed = false;
await withApp(async base => {
  const port = new URL(base).port;
  // A fresh server optimises its dependencies on the first load, which can outlast a check's 30 s navigation.
  const { chromium } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
  const browser = await chromium.launch(launchOptions(chromium));
  const page = await browser.newPage();
  await page.goto(base + "?demo", { timeout: 180_000 });
  await page.waitForSelector("#script p", { timeout: 180_000 }).catch(() => {});
  await browser.close();
  for (const name of names) {
    console.log(`== ${name} ${engine}`);
    // Async: this process serves the app, so it must keep running while the check does.
    const child = spawn(process.execPath, [fileURLToPath(new URL(`./${name}.mjs`, import.meta.url)), engine],
      { env: { ...process.env, PORT: port }, timeout: 300_000 });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { output += chunk; process.stdout.write(chunk); });
    const status = await new Promise(resolve => child.on("close", resolve));
    if (status !== 0 || /^FAIL/m.test(output)) failed = true;
  }
});
process.exit(failed ? 1 : 0);
