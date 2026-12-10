// Every state of the buddy at a header size, light and dark, cropped around it and scaled 3x into one sheet.
//   node app/prototypes/blob-v2/small.mjs [--size 28] [--engine chromium|webkit] [--out evidence/small-28-chromium.png]
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { chromium, webkit } from "playwright";

const { values } = parseArgs({ options: { size: { type: "string", default: "28" }, engine: { type: "string", default: "chromium" }, out: { type: "string" } } });
const size = Number(values.size);
const out = values.out ?? path.join(path.dirname(new URL(import.meta.url).pathname), "evidence", `small-${size}-${values.engine}.png`);
const states = ["idle", "listening", "thinking", "speaking", "error"];
const args = values.engine === "chromium" ? ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] : [];
const browser = await ({ chromium, webkit })[values.engine].launch({ args });
const dir = await mkdtemp(path.join(tmpdir(), "liquid-small-"));
try {
  const rows = [];
  for (const scheme of ["light", "dark"]) {
    const files = [];
    for (const state of states) {
      const page = await browser.newPage({ viewport: { width: 400, height: 300 }, deviceScaleFactor: 2, colorScheme: scheme });
      await page.goto(`http://localhost:5193/prototypes/blob-v2/index.html?stage=1&size=${size}&scheme=${scheme}&state=${state}`);
      await page.evaluate(() => window.liquid.ready);
      await page.waitForTimeout(state === "error" ? 2200 : 1400);
      const box = await page.locator("#coach").boundingBox();
      const pad = size * 0.9;
      const file = path.join(dir, `${scheme}-${state}.png`);
      await page.screenshot({ path: file, clip: { x: box.x - pad, y: box.y - pad, width: box.width + pad * 2, height: box.height + pad * 2 } });
      execFileSync("magick", [file, "-filter", "Lanczos", "-resize", "300%", file]);
      files.push(file);
      await page.close();
    }
    const row = path.join(dir, `${scheme}.png`);
    execFileSync("magick", [...files, "+append", row]);
    rows.push(row);
  }
  execFileSync("magick", [...rows, "-append", out]);
  console.log(out);
} finally {
  await browser.close();
  await rm(dir, { recursive: true, force: true });
}
