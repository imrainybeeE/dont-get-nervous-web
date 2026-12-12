// How fast the app feels on a school Chromebook: the production build, in Chromium with the CPU slowed 4×.
// Each figure is the median of RUNS fresh visits (default 5).
//   first Home      navigation until New speech is on screen, on a first visit (nothing cached; the preview
//                   server is local, so this is parse, run and render time, not download time)
//   JS on first Home  script the first visit loads before New speech shows, gzipped as a host would send it
//   open a speech   pressing a speech card on Home (from its pointerdown) until its script is in the page
//   open Settings   going to Settings until its sections are in the page
//   typing          the slowest key press while typing a sentence in the script editor (Event Timing: input until
//                   the next paint; under 16 ms reads as "<16")
//   idle Home       share of the main thread busy while Home sits untouched for 5 s (the buddy draws on the GPU)
// Usage: npm run app:build && node app/scripts/speed.mjs   (RUNS=n to change the sample)
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { preview } from "vite";
import { launchOptions } from "./browsers.mjs";
const { chromium } = createRequire(new URL("../../package.json", import.meta.url))("playwright");

const RUNS = Number(process.env.RUNS ?? 5);
const server = await preview({ configFile: fileURLToPath(new URL("../vite.config.ts", import.meta.url)), preview: { host: "127.0.0.1", port: 5197, strictPort: false } });
const base = server.resolvedUrls.local[0];
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const results = { firstHome: [], jsKB: [], openSpeech: [], openSettings: [], typingWorst: [], idleBusy: [] };
const dist = new URL("../../dist-app/", import.meta.url);
const gzipKB = paths => Math.round(paths.reduce((sum, path) => sum + gzipSync(readFileSync(new URL("." + path, dist))).length, 0) / 1024);

// Each visit gets its own browser: the GPU process keeps compiled shaders across contexts, so a shared browser would
// make every visit after the first skip the WebGL compiles a real first visit pays for.
async function visit() {
  const browser = await chromium.launch(launchOptions(chromium));
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await cdp.send("Performance.enable");
  return { browser, page, cdp };
}
// A press is timed from its pointerdown: Playwright's click first waits frames to see the target is still, which is
// harness time, not the app's. Other actions are timed from just before they start.
const since = async (page, act, ready) => {
  const start = await page.evaluate(() => {
    window.pressedAt = undefined;
    addEventListener("pointerdown", event => { window.pressedAt ??= event.timeStamp; }, { capture: true, once: true });
    return performance.now();
  });
  await act();
  await page.waitForFunction(ready, null, { timeout: 60000, polling: "raf" });
  return Math.round(await page.evaluate(start => performance.now() - (window.pressedAt ?? start), start));
};

for (let run = 0; run < RUNS; run++) {
  const { browser, page, cdp } = await visit();
  await page.goto(base + "#/home");
  await page.waitForFunction(() => document.querySelector(".home-new")?.getBoundingClientRect().width > 0, null, { timeout: 60000, polling: "raf" });
  results.firstHome.push(Math.round(await page.evaluate(() => performance.now())));
  results.jsKB.push(gzipKB(await page.evaluate(() => performance.getEntriesByType("resource")
    .map(r => URL.parse(r.name)).filter(u => u?.origin === location.origin && u.pathname.endsWith(".js")).map(u => u.pathname))));

  // A library to open from: the English sample, then back Home.
  await page.getByRole("button", { name: "English" }).click();
  await page.waitForSelector("#script p", { timeout: 60000 });
  await page.evaluate(() => { location.hash = "#/home"; });
  await page.waitForSelector(".home-document", { timeout: 60000 });
  await page.waitForTimeout(1500);
  results.openSpeech.push(await since(page, () => page.locator(".home-document").first().click(), () => !!document.querySelector("#script p")));

  await page.waitForTimeout(1500);
  await page.click("#script .script-read p");
  await page.waitForSelector(".script-editor-field");
  await page.keyboard.press("End");
  await page.evaluate(() => {
    window.keyLag = [];
    new PerformanceObserver(list => { for (const e of list.getEntries()) if (/^key|^input|^beforeinput/.test(e.name)) window.keyLag.push(e.duration); })
      .observe({ type: "event", durationThreshold: 16 });
  });
  await page.keyboard.type(" and that is why every student should practise out loud", { delay: 60 });
  await page.waitForTimeout(800);
  results.typingWorst.push(Math.round(Math.max(0, ...await page.evaluate(() => window.keyLag))));
  await page.keyboard.press("Escape");

  await page.evaluate(() => { location.hash = "#/home"; });
  await page.waitForSelector(".home-document", { timeout: 60000 });
  await page.waitForTimeout(3000);
  const busy = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map(m => [m.name, m.value]));
  const a = await busy(); await page.waitForTimeout(5000); const b = await busy();
  results.idleBusy.push(Math.round((b.TaskDuration - a.TaskDuration) / (b.Timestamp - a.Timestamp) * 1000) / 10);

  results.openSettings.push(await since(page, () => page.evaluate(() => { location.hash = "#/settings"; }), () => !!document.querySelector(".settings-nav a")));
  await browser.close();
}

const rows = [
  ["first Home", "ms", results.firstHome], ["JS on first Home (gzip)", "KB", results.jsKB], ["open a speech", "ms", results.openSpeech],
  ["open Settings", "ms", results.openSettings], ["typing, slowest key", "ms", results.typingWorst],
  ["idle Home, main thread busy", "%", results.idleBusy],
];
console.log(`Median of ${RUNS} runs (production build, Chromium, CPU 4× slower):`);
// Event Timing reports only events of 16 ms or more, so 0 means every key painted within a frame.
const shown = (label, v) => label.startsWith("typing") && v === 0 ? "<16" : String(v);
for (const [label, unit, values] of rows) console.log(`  ${label.padEnd(28)} ${shown(label, median(values)).padStart(6)} ${unit.padEnd(2)}   runs: ${values.map(v => shown(label, v)).join(", ")}`);
await new Promise(resolve => server.httpServer.close(resolve));
