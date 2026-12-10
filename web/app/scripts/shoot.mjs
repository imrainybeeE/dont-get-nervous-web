// Screenshots any page or local HTML file in Chromium and WebKit, at the plan's viewports and in both color schemes.
//   node app/scripts/shoot.mjs <url-or-file> --out <dir> [--name prefix] [--viewport laptop,ipad-landscape]
//     [--engine chromium,webkit] [--scheme light,dark] [--hover "<css selector>"] [--press "<css selector>"] [--wait 400]
// The scheme is passed as ?scheme=light|dark and as the browser's prefers-color-scheme.
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { chromium, webkit } from "playwright";
import { launchOptions } from "./browsers.mjs";

const viewports = {
  laptop: { width: 1440, height: 900 },
  "ipad-landscape": { width: 1180, height: 820 },
  "ipad-portrait": { width: 820, height: 1180 },
  phone: { width: 390, height: 844 },
};
const engines = { chromium, webkit };
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: "string" },
    name: { type: "string", default: "shot" },
    viewport: { type: "string", default: "laptop,ipad-landscape" },
    engine: { type: "string", default: "chromium,webkit" },
    scheme: { type: "string", default: "light,dark" },
    hover: { type: "string" },
    press: { type: "string" },
    wait: { type: "string", default: "400" },
  },
});
const target = positionals[0];
if (!target || !values.out) {
  console.error("Usage: node app/scripts/shoot.mjs <url-or-file> --out <dir> [--name prefix] [--viewport ...] [--engine ...] [--scheme ...]");
  process.exit(1);
}
const base = /^https?:\/\//.test(target) ? new URL(target) : pathToFileURL(path.resolve(target));
const list = (value, choices) => value.split(",").map((v) => v.trim()).filter(Boolean).map((v) => {
  if (!(v in choices)) throw new Error(`Unknown "${v}"; choose ${Object.keys(choices).join(", ")}`);
  return v;
});
await mkdir(values.out, { recursive: true });
const written = [];
for (const engineName of list(values.engine, engines)) {
  const browser = await engines[engineName].launch(launchOptions(engines[engineName]));
  try {
    for (const viewportName of list(values.viewport, viewports)) {
      for (const scheme of values.scheme.split(",").map((s) => s.trim()).filter(Boolean)) {
        const page = await browser.newPage({ viewport: viewports[viewportName], colorScheme: scheme === "dark" ? "dark" : "light", deviceScaleFactor: 2 });
        const url = new URL(base);
        url.searchParams.set("scheme", scheme);
        await page.goto(url.href, { waitUntil: "load" });
        await page.evaluate(() => document.fonts?.ready);
        if (values.hover) await page.hover(values.hover);
        if (values.press) {
          await page.hover(values.press);
          await page.mouse.down();
        }
        await page.waitForTimeout(Number(values.wait));
        const file = path.join(values.out, `${values.name}-${engineName}-${viewportName}-${scheme}.png`);
        await page.screenshot({ path: file });
        if (values.press) await page.mouse.up();
        written.push(file);
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
}
console.log(written.join("\n"));
