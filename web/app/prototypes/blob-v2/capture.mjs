// Evidence for the liquid character. Run from web/: node app/prototypes/blob-v2/capture.mjs [scenario ...]
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { parseArgs, promisify } from "node:util";
import { chromium, webkit } from "playwright";

const exec = promisify(execFile);
const evidence = fileURLToPath(new URL("./evidence/", import.meta.url));
const viewport = { width: 1280, height: 800 };
const dpr = 2;
const states = ["idle", "listening", "thinking", "speaking", "error"];
const moments = ["clean", "stumble", "greet"];
const all = [...states, ...moments, "pet", "pokes", "hover", "press", "drag", "flick", "touch", "themes", "fallback", "focus", "video", "perf"];
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    engine: { type: "string", default: "chromium" },
    scheme: { type: "string", default: "light" },
    base: { type: "string", default: "http://localhost:5193/prototypes/blob-v2/index.html" },
  },
});
const { engine, scheme, base } = values;
if (!["chromium", "webkit"].includes(engine) || !["light", "dark"].includes(scheme) ||
    positionals.some(s => !all.includes(s))) {
  throw new Error("Usage: capture.mjs [scenario ...] [--engine chromium|webkit] [--scheme light|dark] [--base URL]\nScenarios: " + all.join(", "));
}
const selected = positionals.length ? [...new Set(positionals)] : all;
const gpuArgs = ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"];
const bg = { light: "#e9efe6", dark: "#141a16" };
const ink = { light: "#141a16", dark: "#e9efe6" };
const font = "/System/Library/Fonts/Supplemental/Arial.ttf";
let browser;
let renderer;

function targetURL(params) {
  const url = new URL(base);
  for (const [k, v] of Object.entries(params)) {
    if (v == null) url.searchParams.delete(k);
    else url.searchParams.set(k, String(v));
  }
  return url.href;
}

async function withContext(signal, options, fn) {
  signal.throwIfAborted();
  const context = await browser.newContext({ viewport, deviceScaleFactor: dpr, colorScheme: scheme, ...options });
  // Closing the context interrupts in-flight Playwright calls at the deadline.
  const abort = () => { void context.close().catch(() => {}); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    signal.throwIfAborted();
    context.setDefaultTimeout(10000);
    return await fn(context);
  } finally {
    signal.removeEventListener("abort", abort);
    await context.close();
  }
}

async function openPage(context, options = {}) {
  const { state = "idle", stage = true, color, fallback, still, pageScheme = scheme } = options;
  const page = await context.newPage();
  await page.goto(targetURL({ state, scheme: pageScheme, color, stage: stage ? 1 : null, fallback, still }),
    { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => Boolean(window.liquid?.ready && document.querySelector("#coach")));
  await page.evaluate(() => window.liquid.ready);
  await page.locator("#coach").waitFor({ state: "visible" });
  return page;
}

const setState = (page, s) => page.evaluate(s => window.liquid.setState(s), s);
const setLevel = (page, x) => page.evaluate(x => window.liquid.setLevel(x), x);

async function geometry(page) {
  const b = await page.locator("#coach").boundingBox();
  if (!b || b.width <= 0 || b.height <= 0) throw new Error("#coach has no visible bounds");
  const v = page.viewportSize();
  const x = b.x + b.width / 2, y = b.y + b.height / 2;
  const left = Math.max(0, Math.floor(x - 1.5 * b.width));
  const top = Math.max(0, Math.floor(y - 1.5 * b.height));
  const right = Math.min(v.width, Math.ceil(x + 1.5 * b.width));
  const bottom = Math.min(v.height, Math.ceil(y + 1.5 * b.height));
  return {
    x, y, w: b.width, h: b.height, viewport: v,
    clip: { x: left, y: top, width: right - left, height: bottom - top },
  };
}
function point(g, dx, dy) {
  return {
    x: Math.max(1, Math.min(g.viewport.width - 1, g.x + dx * g.w)),
    y: Math.max(1, Math.min(g.viewport.height - 1, g.y + dy * g.h)),
  };
}
const mouseMove = (page, p) => page.mouse.move(p.x, p.y);
async function at(start, ms, signal) {
  signal.throwIfAborted();
  const delay = start + ms - performance.now();
  if (delay > 0) await sleep(delay, undefined, { signal });
}
async function moveOver(move, from, to, duration, signal, stepMs = 16) {
  const start = performance.now(), steps = Math.ceil(duration / stepMs);
  for (let i = 1; i <= steps; i++) {
    await at(start, duration * i / steps, signal);
    const t = i / steps;
    await move({ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t });
  }
}

async function pointer(page, context, touch) {
  if (!touch) return {
    move: p => mouseMove(page, p),
    down: async p => { await mouseMove(page, p); await page.mouse.down(); },
    up: () => page.mouse.up(),
  };
  const cdp = await context.newCDPSession(page);
  const dispatch = (type, p) => cdp.send("Input.dispatchTouchEvent", {
    type, touchPoints: p ? [{ x: p.x, y: p.y, id: 1 }] : [],
  });
  return {
    down: p => dispatch("touchStart", p),
    move: p => dispatch("touchMove", p),
    up: () => dispatch("touchEnd"),
  };
}

async function hover(page, g, signal, duration = 1200) {
  const from = point(g, -1.45, 0), to = point(g, 1.45, 0);
  await mouseMove(page, from);
  await moveOver(p => mouseMove(page, p), from, to, duration, signal);
}
// Slow strokes back and forth across the face: petting.
async function pet(page, g, signal, duration = 2600) {
  const start = performance.now();
  while (performance.now() - start < duration) {
    const t = (performance.now() - start) / 1000;
    await mouseMove(page, point(g, 0.16 * Math.sin(t * 2.2), 0.04 + 0.06 * Math.sin(t * 1.3)));
    await sleep(16, undefined, { signal });
  }
}
// Five quick pokes: it gets grumpy.
async function pokes(page, g, signal) {
  await mouseMove(page, point(g, 0.15, 0.1));
  for (let i = 0; i < 5; i++) {
    await page.mouse.down();
    await sleep(60, undefined, { signal });
    await page.mouse.up();
    await sleep(150, undefined, { signal });
  }
}
async function press(page, g, signal, lead = 35) {
  await mouseMove(page, point(g, 0, 0));
  await sleep(lead, undefined, { signal });
  await page.mouse.down();
  await sleep(300, undefined, { signal });
  await page.mouse.up();
}
async function drag(p, g, signal) {
  const center = point(g, 0, 0), end = point(g, 1.4 / Math.SQRT2, -1.4 / Math.SQRT2);
  await p.down(center);
  await moveOver(p.move, center, end, 500, signal);
  await sleep(200, undefined, { signal });
  await p.up();
}
async function flick(p, g, signal) {
  const center = point(g, 0, 0), end = point(g, 1.5, 0);
  await p.down(center);
  // Four input updates fit a 60 ms flick on a 60 Hz compositor.
  await moveOver(p.move, center, end, 60, signal, 15);
  await p.up();
}

// A seeded burst envelope gives repeatable, speech-like motion across captures.
function levelAt(ms) {
  const t = ms / 1000;
  const burst = Math.sin(Math.floor(t * 8) * 78.233 + 12.9898) * 43758.5453;
  const random = burst - Math.floor(burst);
  return Math.max(0, Math.min(1, .42 + .24 * Math.sin(t * 11) + .18 * Math.sin(t * 23 + .7) + (random > .72 ? .32 : 0)));
}
async function levels(page, duration, interval, signal, start = performance.now()) {
  for (let ms = 0; ms < duration; ms += interval) {
    await at(start, ms, signal);
    await setLevel(page, levelAt(ms));
  }
}

// Use deadlines rather than sleeping after screenshots. Input runs on its own
// timeline, so PNG encoding cannot slow a drag. Labels report observed capture
// time, not an invented nominal time if the browser misses a deadline.
async function frames(page, g, dir, count, interval, signal, start = performance.now()) {
  const tiles = [];
  for (let i = 0; i < count; i++) {
    await at(start, i * interval, signal);
    const before = performance.now();
    const file = path.join(dir, String(i).padStart(3, "0") + ".png");
    await page.screenshot({ path: file, clip: g.clip, scale: "css" });
    const after = performance.now();
    // The actual compositor readback happens within this interval.
    const offset = Math.max(0, Math.round((before + after) / 2 - start));
    tiles.push({ file, label: offset + " ms", offset });
  }
  const span = tiles.at(-1).offset - tiles[0].offset;
  const achieved = span / Math.max(1, count - 1);
  console.log("  " + count + " frames; requested " + interval + " ms, observed mean " + achieved.toFixed(1) + " ms between capture midpoints");
  if (achieved > interval * 1.1) console.warn("  Capture is slower than requested; use the actual time labels.");
  return tiles;
}

async function montage(tiles, name, columns, surface, signal) {
  signal.throwIfAborted();
  const output = path.join(evidence, name + ".png");
  const args = ["montage", "-font", font, "-pointsize", "14", "-fill", ink[surface], "-background", bg[surface]];
  for (const { file, label } of tiles) args.push("-label", label, file);
  args.push("-tile", columns + "x", "-geometry", "300x+2+2", output);
  await exec("magick", args, { signal });
  signal.throwIfAborted();
  console.log("  " + output);
}
async function parallel(...jobs) {
  // Wait for every job to settle before removing frames or closing its page.
  const results = await Promise.allSettled(jobs);
  const rejected = results.find(r => r.status === "rejected");
  if (rejected) throw rejected.reason;
  return results.map(r => r.value);
}
async function strip(name, signal, dir) {
  await withContext(signal, { hasTouch: name === "touch" }, async context => {
    const page = await openPage(context, { state: states.includes(name) && name !== "error" ? name : "idle" });
    const g = await geometry(page);
    let count, interval, motion;
    if (name === "idle" || name === "thinking") [count, interval] = [18, 120];
    if (name === "listening") [count, interval] = [18, 60];
    if (name === "speaking") [count, interval] = [18, 50];
    if (name === "error") {
      [count, interval] = [24, 40];
      await setState(page, "error");
    }
    if (moments.includes(name)) {
      [count, interval] = [24, 60];
      await page.evaluate(n => (n === "greet" ? window.liquid.greet() : window.liquid.react(n)), name);
    }
    if (name === "hover") {
      [count, interval] = [18, 1200 / 17];
      await mouseMove(page, point(g, -1.45, 0));
      motion = () => hover(page, g, signal);
    }
    if (name === "pet") {
      [count, interval] = [24, 120];
      await mouseMove(page, point(g, 0, 0.04));
      motion = () => pet(page, g, signal);
    }
    if (name === "pokes") {
      [count, interval] = [24, 90];
      motion = () => pokes(page, g, signal);
    }
    if (name === "press") {
      [count, interval] = [20, 35];
      await mouseMove(page, point(g, 0, 0));
      motion = () => press(page, g, signal);
    }
    if (name === "drag" || name === "touch") {
      [count, interval] = [49, 40];
      const p = await pointer(page, context, name === "touch");
      motion = () => drag(p, g, signal);
    }
    if (name === "flick") {
      [count, interval] = [51, 30];
      await flick(await pointer(page, context, false), g, signal);
    }
    const start = performance.now();
    if (name === "listening" || name === "speaking") {
      motion = () => levels(page, count * interval, interval, signal, start);
    }
    const [tiles] = await parallel(frames(page, g, dir, count, interval, signal, start), motion?.());
    await montage(tiles, name + "-" + scheme, 6, scheme, signal);
  });
}

async function samples(name, signal, dir) {
  const colors = ["#3fbf68", "#1fb3a3", "#ff6b8b", "#f2c43c", "#6d7cff"];
  const tiles = [];
  for (const pageScheme of ["light", "dark"]) {
    const cases = name === "themes"
      ? colors.map(color => ({ color, label: pageScheme + " " + color }))
      : [{ fallback: 1, label: pageScheme + " fallback" }, { still: 1, label: pageScheme + " reduced motion" }];
    await withContext(signal, { colorScheme: pageScheme }, async context => {
      for (const { label, ...options } of cases) {
        const page = await openPage(context, { pageScheme, ...options });
        try {
          const file = path.join(dir, String(tiles.length) + ".png");
          await page.screenshot({ path: file, clip: (await geometry(page)).clip, scale: "css" });
          tiles.push({ file, label });
        } finally {
          await page.close();
        }
      }
    });
  }
  await montage(tiles, name, name === "themes" ? 5 : 2, scheme, signal);
}

async function focus(signal) {
  await withContext(signal, {}, async context => {
    const page = await openPage(context);
    for (let i = 0; i < 50; i++) {
      await page.keyboard.press("Tab");
      if (await page.evaluate(() => document.activeElement?.id === "coach")) {
        await page.screenshot({ path: path.join(evidence, "focus-" + scheme + ".png"), clip: (await geometry(page)).clip, scale: "css" });
        return;
      }
    }
    throw new Error("#coach did not receive keyboard focus after 50 Tab presses");
  });
}

async function video(signal, dir) {
  let recording;
  await withContext(signal, { deviceScaleFactor: 1, recordVideo: { dir, size: viewport } }, async context => {
    const page = await openPage(context);
    recording = page.video();
    const g = await geometry(page), p = await pointer(page, context, false);
    await sleep(500, undefined, { signal });
    await hover(page, g, signal);
    await press(page, g, signal);
    await sleep(400, undefined, { signal });
    await drag(p, g, signal);
    await sleep(1100, undefined, { signal });
    await flick(p, g, signal);
    await sleep(1500, undefined, { signal });
    for (const state of states) {
      await setState(page, state);
      if (state === "listening" || state === "speaking") await levels(page, 2500, 50, signal);
      else await sleep(2500, undefined, { signal });
    }
  });
  signal.throwIfAborted();
  const webm = path.join(evidence, "liquid-demo.webm");
  await recording.saveAs(webm);
  let ffmpeg = true;
  try { await exec("ffmpeg", ["-version"], { signal }); }
  catch (error) { if (error.code !== "ENOENT") throw error; ffmpeg = false; }
  if (ffmpeg) {
    await exec("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", webm, "-c:v", "libx264", "-preset", "fast", "-pix_fmt", "yuv420p", "-movflags", "+faststart", path.join(evidence, "liquid-demo.mp4")], { signal });
  }
  console.log("  " + webm + (ffmpeg ? " + MP4" : " (ffmpeg unavailable)"));
  console.log("  Playwright records at a low fixed frame rate; use strips and perf.json for motion/timing judgments.");
}

async function perf(signal) {
  const phases = [];
  await withContext(signal, {}, async context => {
    for (const stage of [false, true]) {
      const page = await openPage(context, { stage });
      try {
        const g = await geometry(page);
        const prefix = stage ? "stage" : "page";
        for (const phase of ["idle", "interaction"]) {
          await page.evaluate(() => window.liquid.resetStats());
          const start = performance.now();
          if (phase === "idle") await at(start, 5000, signal);
          else {
            const p = await pointer(page, context, false);
            await hover(page, g, signal);
            await press(page, g, signal);
            await drag(p, g, signal);
            await hover(page, g, signal);
            await press(page, g, signal);
            await drag(p, g, signal);
            await at(start, 5000, signal);
          }
          const stats = await page.evaluate(() => window.liquid.stats());
          if (!stats || !Number.isFinite(stats.frames) || stats.frames <= 0 ||
              !Number.isFinite(stats.avgFrameMs) || !Number.isFinite(stats.p95FrameMs) ||
              !Number.isFinite(stats.avgCpuMs) || !(stats.gpuMs === null || Number.isFinite(stats.gpuMs))) {
            throw new Error("Invalid liquid.stats(): " + JSON.stringify(stats));
          }
          if (/swiftshader|llvmpipe/i.test(stats.renderer ?? "")) throw new Error("Software renderer in page stats: " + stats.renderer);
          phases.push({ name: prefix + "-" + phase, ...stats, elapsedMs: Math.round(performance.now() - start) });
        }
      } finally {
        await page.close();
      }
    }
  });
  signal.throwIfAborted();
  const output = path.join(evidence, "perf.json");
  await writeFile(output, JSON.stringify({ renderer, engine, viewport, dpr, phases }, null, 2) + "\n");
  console.table(phases.map(({ name, frames, avgFrameMs, p95FrameMs, avgCpuMs, gpuMs, elapsedMs }) =>
    ({ name, frames, avgFrameMs, p95FrameMs, avgCpuMs, gpuMs, elapsedMs })));
  console.log("  " + output);
}

async function run(name) {
  if (name === "touch" && engine === "webkit") {
    console.log("SKIP touch: CDP touch events are Chromium-only.");
    return;
  }
  console.log("\n" + name + ":");
  const dir = await mkdtemp(path.join(evidence, ".capture-"));
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(new Error(name + " exceeded 30 seconds")), 30000);
  const signal = controller.signal;
  try {
    if (name === "themes" || name === "fallback") await samples(name, signal, dir);
    else if (name === "focus") await focus(signal);
    else if (name === "video") await video(signal, dir);
    else if (name === "perf") await perf(signal);
    else await strip(name, signal, dir);
    signal.throwIfAborted();
  } finally {
    clearTimeout(deadline);
    await rm(dir, { recursive: true, force: true });
  }
}

try {
  await mkdir(evidence, { recursive: true });
  browser = await (engine === "chromium" ? chromium.launch({
    channel: "chromium", headless: true, args: gpuArgs,
  }) : webkit.launch({ headless: true }));
  const probe = await browser.newPage();
  try {
    renderer = await probe.evaluate(() => {
      const gl = document.createElement("canvas").getContext("webgl2");
      if (!gl) return null;
      const debug = gl.getExtension("WEBGL_debug_renderer_info");
      const result = debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : null;
      gl.getExtension("WEBGL_lose_context")?.loseContext();
      return result;
    });
    console.log("Renderer (" + engine + "): " + (renderer ?? "unmasked WebGL2 renderer unavailable"));
    if (/swiftshader|llvmpipe/i.test(renderer ?? "")) throw new Error("Software WebGL renderer; refusing evidence capture.");
    if (!renderer && engine === "chromium") throw new Error("Cannot verify Chromium hardware WebGL2 renderer.");
    if (!renderer) console.warn("Hardware renderer could not be verified in WebKit.");
  } finally {
    await probe.close();
  }
  for (const name of selected) {
    try { await run(name); }
    catch (error) { process.exitCode = 1; console.error("FAIL " + name + ": " + (error.stack ?? error)); }
  }
} finally {
  await browser?.close();
}
