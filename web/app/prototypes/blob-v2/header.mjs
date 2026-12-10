// The buddy in the real app's coach header: light and dark, cropped around the header and scaled 3x.
//   node app/prototypes/blob-v2/header.mjs [--engine chromium|webkit] [--base http://localhost:5193/]
import { execFileSync } from "node:child_process";
import path from "node:path";
import { parseArgs } from "node:util";
import { chromium, webkit } from "playwright";

const { values } = parseArgs({ options: { engine: { type: "string", default: "chromium" }, base: { type: "string", default: "http://localhost:5193/" } } });
const out = path.join(path.dirname(new URL(import.meta.url).pathname), "evidence", "app");
const args = values.engine === "chromium" ? ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] : [];
const browser = await ({ chromium, webkit })[values.engine].launch({ args });
try {
  for (const scheme of ["light", "dark"]) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: scheme });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`${values.base}?scheme=${scheme}&layout=main`);
    const header = page.locator(".coach-mascot").first();
    await header.waitFor({ state: "attached", timeout: 15000 });
    await page.waitForTimeout(1500);
    const mode = await header.getAttribute("data-mode");
    const box = await header.boundingBox();
    const full = path.join(out, `${values.engine}-${scheme}-page.png`);
    await page.screenshot({ path: full });
    if (box && box.width) {
      const crop = path.join(out, `${values.engine}-${scheme}-header.png`);
      await page.screenshot({ path: crop, clip: { x: box.x - 16, y: box.y - 14, width: 180, height: box.height + 28 } });
      execFileSync("magick", [crop, "-filter", "Lanczos", "-resize", "300%", crop]);
      console.log(scheme, "mode", mode, "box", Math.round(box.width), crop);
    } else console.log(scheme, "header not visible; mode", mode, full);
    if (errors.length) console.log("page errors:", errors);
    await page.close();
  }
} finally {
  await browser.close();
}
