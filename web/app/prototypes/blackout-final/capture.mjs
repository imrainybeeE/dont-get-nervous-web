// Drives a blackout page through a take and captures stills and frame strips at chosen moments.
//   node app/prototypes/blackout-final/capture.mjs <url> --out <dir> --name <prefix>
//     [--viewport laptop|ipad-landscape|phone] [--scheme light|dark] [--reduced] [--engine chromium|webkit]
//     [--start "window.startDemo()"] [--stills 0,4000] [--strip 5000:16:120] [--keys "Space@9000,Escape@12000"] [--again 9500]
// Times are milliseconds after the start action. A strip is start:frames:interval and becomes one contact sheet.
import { execFileSync } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { chromium, webkit } from "playwright";

const viewports = { laptop: { width: 1440, height: 900 }, "ipad-landscape": { width: 1180, height: 820 }, phone: { width: 390, height: 844 } };
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: "string" }, name: { type: "string", default: "shot" }, viewport: { type: "string", default: "laptop" },
    scheme: { type: "string", default: "light" }, reduced: { type: "boolean", default: false },
    engine: { type: "string", default: "chromium" }, start: { type: "string", default: "window.startDemo()" },
    stills: { type: "string", default: "" }, strip: { type: "string", default: "" }, keys: { type: "string", default: "" },
    columns: { type: "string", default: "4" }, again: { type: "string", default: "" },
  },
});
const url = positionals[0];
if (!url || !values.out) { console.error("Usage: capture.mjs <url> --out <dir> --name <prefix> [...]"); process.exit(1); }

const events = [];
for (const at of values.stills.split(",").filter(Boolean)) events.push({ at: Number(at), kind: "still" });
for (const spec of values.strip.split(",").filter(Boolean)) {
  const [start, frames, interval] = spec.split(":").map(Number);
  const strip = { start, files: [] };
  for (let i = 0; i < frames; i++) events.push({ at: start + i * interval, kind: "frame", strip, i });
}
for (const spec of values.keys.split(",").filter(Boolean)) {
  const [key, at] = spec.split("@");
  events.push({ at: Number(at), kind: "key", key });
}
for (const at of values.again.split(",").filter(Boolean)) events.push({ at: Number(at), kind: "again" });
events.sort((a, b) => a.at - b.at || (a.kind === "key" ? -1 : 1));

await mkdir(values.out, { recursive: true });
const browser = await ({ chromium, webkit })[values.engine].launch();
try {
  const page = await browser.newPage({
    viewport: viewports[values.viewport], colorScheme: values.scheme === "dark" ? "dark" : "light",
    reducedMotion: values.reduced ? "reduce" : "no-preference",
  });
  page.on("pageerror", (error) => console.error("pageerror:", error.message));
  const target = new URL(url);
  target.searchParams.set("scheme", values.scheme);
  await page.goto(target.href, { waitUntil: "load" });
  await page.evaluate(() => document.fonts?.ready);
  await page.waitForTimeout(400);
  const tag = `${values.viewport}-${values.scheme}${values.reduced ? "-reduced" : ""}`;
  const t0 = Date.now();
  if (values.start) await page.evaluate(values.start);
  for (const event of events) {
    const wait = event.at - (Date.now() - t0);
    if (wait > 0) await page.waitForTimeout(wait);
    if (event.kind === "key") await page.keyboard.press(event.key);
    else if (event.kind === "again") await page.evaluate(values.start);
    else if (event.kind === "still") {
      const file = path.join(values.out, `${values.name}-${tag}-${String(event.at).padStart(5, "0")}.png`);
      await page.screenshot({ path: file });
      console.log(file);
    } else {
      const dir = path.join(values.out, `${values.name}-${tag}-${event.strip.start}-parts`);
      await mkdir(dir, { recursive: true });
      const file = path.join(dir, `${String(event.i).padStart(3, "0")}.png`);
      await page.screenshot({ path: file });
      event.strip.files.push(file);
    }
  }
  const strips = new Set(events.filter((e) => e.kind === "frame").map((e) => e.strip));
  const size = values.viewport === "phone" ? "260x563+4+4" : "560x350+4+4";
  for (const strip of strips) {
    const sheet = path.join(values.out, `${values.name}-${tag}-strip-${strip.start}.png`);
    execFileSync("magick", ["montage", "-font", "/System/Library/Fonts/Supplemental/Arial.ttf", ...strip.files, "-tile", `${values.viewport === "phone" ? 8 : values.columns}x`, "-geometry", size, "-background", "#777", sheet]);
    await rm(path.dirname(strip.files[0]), { recursive: true, force: true });
    console.log(sheet);
  }
} finally {
  await browser.close();
}
