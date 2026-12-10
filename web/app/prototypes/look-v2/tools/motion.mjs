// Usage: node tools/motion.mjs <url> <out.png> "<js action>" [frames=16] [every=40] [viewport=1440x900] [crop=x,y,w,h] [scheme=light|dark] (motion runs at 1/10 speed).
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
const { chromium } = createRequire(import.meta.url)("playwright");
const [, , url, out, action, frames = "16", every = "40", vp = "1440x900", cropArg = "", schemeArg] = process.argv;
const crop = cropArg.startsWith("scheme=") ? "" : cropArg.replace(/^crop=/, "");
const scheme = (schemeArg ?? (cropArg.startsWith("scheme=") ? cropArg : undefined))?.replace(/^scheme=/, "");
if (scheme !== undefined && !["light", "dark"].includes(scheme)) throw new Error("Expected scheme=light|dark");
const SLOW = 10;
const [w, h] = vp.split("x").map(Number);
const dir = mkdtempSync(path.join(tmpdir(), "motion-"));
let browser;
try {
  browser = await chromium.launch();
  const u = new URL(url); u.searchParams.set("slow", SLOW);
  if (scheme) u.searchParams.set("scheme", scheme);
  const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1,
    ...(scheme ? { colorScheme: scheme } : {}) });
  const response = await page.goto(u.href, { waitUntil: "load" });
  if (response && !response.ok()) throw new Error(`Could not load ${u.href}: ${response.status()}`);
  await page.evaluate(() => document.fonts.ready);
  try { await page.waitForSelector("html[data-ready]", { state: "attached", timeout: 4000 }); }
  catch (error) {
    if (error.name !== "TimeoutError") throw error;
    console.warn(`Warning: html[data-ready] timed out after 4 s on ${u.href}; continuing`);
  }
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Animation.enable");
  await cdp.send("Animation.setPlaybackRate", { playbackRate: 1 / SLOW });
  const clip = crop ? Object.fromEntries(crop.split(",").map(Number).map((v, i) => [["x", "y", "width", "height"][i], v])) : undefined;
  const files = [];
  const t0 = Date.now();
  await page.evaluate(action);
  for (let i = 0; i < Number(frames); i++) {
    const due = t0 + i * Number(every) * SLOW;
    await page.waitForTimeout(Math.max(0, due - Date.now()));
    const f = path.join(dir, `${String(i).padStart(3, "0")}.png`);
    await page.screenshot({ path: f, clip });
    files.push(f);
  }
  const rows = [];
  for (let i = 0; i < files.length; i += 4) rows.push(["(", ...files.slice(i, i + 4), "+append", ")"]);
  execFileSync("magick", [...rows.flat(), "-append", out]);
  console.log(out);
} finally {
  try { await browser?.close(); }
  finally { rmSync(dir, { recursive: true, force: true }); }
}
