// Captures a page as a strip of frames (for judging motion from stills) and joins them into one contact sheet.
//   node app/scripts/frames.mjs <url> --out <dir> --name <prefix> [--action "<js run in the page first>"]
//     [--delay 0] [--frames 12] [--interval 80] [--viewport laptop] [--engine chromium] [--scheme light] [--columns 4]
import { execFileSync } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { chromium, webkit } from "playwright";
import { launchOptions } from "./browsers.mjs";

const viewports = { laptop: { width: 1440, height: 900 }, "ipad-landscape": { width: 1180, height: 820 }, phone: { width: 390, height: 844 } };
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: "string" }, name: { type: "string", default: "frames" }, action: { type: "string" },
    delay: { type: "string", default: "0" }, frames: { type: "string", default: "12" }, interval: { type: "string", default: "80" },
    viewport: { type: "string", default: "laptop" }, engine: { type: "string", default: "chromium" },
    scheme: { type: "string", default: "light" }, columns: { type: "string", default: "4" },
  },
});
const url = positionals[0];
if (!url || !values.out) { console.error("Usage: node app/scripts/frames.mjs <url> --out <dir> --name <prefix> [--action js]"); process.exit(1); }
const browser = await ({ chromium, webkit })[values.engine].launch(launchOptions(({ chromium, webkit })[values.engine]));
const dir = path.join(values.out, `${values.name}-parts`);
await mkdir(dir, { recursive: true });
try {
  const page = await browser.newPage({ viewport: viewports[values.viewport], colorScheme: values.scheme === "dark" ? "dark" : "light" });
  const target = new URL(url);
  target.searchParams.set("scheme", values.scheme);
  await page.goto(target.href, { waitUntil: "load" });
  await page.waitForTimeout(500);
  if (values.action) await page.evaluate(values.action);
  await page.waitForTimeout(Number(values.delay));
  const files = [];
  for (let i = 0; i < Number(values.frames); i++) {
    const file = path.join(dir, `${String(i).padStart(3, "0")}.png`);
    await page.screenshot({ path: file });
    files.push(file);
    await page.waitForTimeout(Number(values.interval));
  }
  const sheet = path.join(values.out, `${values.name}.png`);
  execFileSync("magick", ["montage", ...files, "-tile", `${values.columns}x`, "-geometry", "720x450+6+6", "-background", "#888", sheet]);
  await rm(dir, { recursive: true, force: true });
  console.log(sheet);
} finally {
  await browser.close();
}
