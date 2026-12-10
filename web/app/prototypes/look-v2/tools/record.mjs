// Usage: node tools/record.mjs <url> <out.mp4> --steps '<json>' [--viewport 1440x900] [--scheme light|dark] [--fps 60] [--max 8] [--gpu]
// node tools/record.mjs http://127.0.0.1:<port>/index.html shots/layout.mp4 --steps '[{"wait":400},{"eval":"lookDemo.layout(\u0027sheet\u0027)"},{"wait":900},{"eval":"lookDemo.layout(\u0027main\u0027)"},{"wait":900}]'
// node tools/record.mjs http://127.0.0.1:5181/prototypes/blackout-final/index.html shots/blackout.mp4 --steps '[{"wait":500},{"key":"KeyB"},{"wait":4000}]'
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import path from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright");
const [, , url, out, ...args] = process.argv;
const options = { viewport: "1440x900", fps: "60", max: "8" };
let gpu = false;
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === "--gpu") { gpu = true; continue; }
  const key = arg.slice(2);
  if (!["--steps", "--viewport", "--scheme", "--fps", "--max"].includes(arg) || args[i + 1] === undefined) {
    throw new Error(`Unknown or missing option: ${arg}`);
  }
  options[key] = args[++i];
}
if (!url || !out || !options.steps || !/\.mp4$/i.test(out)) throw new Error("Expected URL, out.mp4 and --steps JSON");
const u = new URL(url);
const [width, height] = options.viewport.split("x").map(Number);
const fps = Number(options.fps), max = Number(options.max);
const scheme = options.scheme;
if (!/^\d+x\d+$/.test(options.viewport) || ![width, height].every(n => Number.isSafeInteger(n) && n > 0)) {
  throw new Error("Expected --viewport WIDTHxHEIGHT");
}
if (!Number.isSafeInteger(fps) || fps <= 0 || !Number.isFinite(max) || max <= 0 || max * 1000 > 2147483647) {
  throw new Error("Expected positive integer --fps and positive --max seconds");
}
if (max * fps < 1) throw new Error("--max must accommodate at least one output frame");
if (scheme !== undefined && !["light", "dark"].includes(scheme)) throw new Error("Expected --scheme light|dark");
if (scheme) u.searchParams.set("scheme", scheme);
const steps = JSON.parse(options.steps);
const finite = n => typeof n === "number" && Number.isFinite(n);
const point = p => Array.isArray(p) && p.length === 2 && p.every(finite);
if (!Array.isArray(steps)) throw new Error("Expected a JSON array of steps");
for (const [i, step] of steps.entries()) {
  if (!step || typeof step !== "object" || Object.keys(step).length !== 1) throw new Error(`Invalid step ${i}`);
  const [kind, value] = Object.entries(step)[0];
  const valid = kind === "wait" ? finite(value) && value >= 0 && value <= 2147483647
    : ["eval", "key", "click", "down"].includes(kind) ? typeof value === "string" && value.length > 0
    : kind === "up" ? value === true
    : kind === "drag" && value && point(value.from) && point(value.to) && finite(value.ms) && value.ms > 0;
  if (!valid) throw new Error(`Invalid ${kind} step at index ${i}`);
}

const dir = mkdtempSync(path.join(tmpdir(), "record-"));
const frames = [], stepTimestamps = [], pageErrors = [];
const pendingAcks = new Set();
const abort = new AbortController();
let browser, cdp, timer, recording = false, accepting = false, start, end, renderer, outputDir;
let captureError, capped = false, outOfOrderFrames = 0, ready = true;
let origin, actionsEndMs;
const elapsed = () => performance.now() - start;
const pause = ms => sleep(Math.max(0, ms), undefined, { signal: abort.signal });
let firstFrame, failCapture;
const initialFrame = new Promise(resolve => { firstFrame = resolve; });
const captureFailure = new Promise(resolve => { failCapture = resolve; });
function fail(error) {
  captureError ??= error;
  failCapture();
}
function checkActive() {
  abort.signal.throwIfAborted();
  if (elapsed() >= max * 1000) {
    // The timer may have been delayed by a busy event loop.
    capped = true;
    abort.abort();
    abort.signal.throwIfAborted();
  }
}
async function bounded(promise, ms, label) {
  let timeout;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error(`${label} timed out`)), ms);
    })]);
  } finally { clearTimeout(timeout); }
}

async function perform(page, step, entry) {
  checkActive();
  const [kind, value] = Object.entries(step)[0];
  if (kind === "wait") return pause(value);
  if (kind === "eval") return page.evaluate(value);
  if (kind === "key") return page.keyboard.press(value);
  if (kind === "click") return page.locator(value).click({ timeout: Math.max(1, max * 1000 - elapsed()) });
  if (kind === "down") {
    const locator = page.locator(value);
    await locator.scrollIntoViewIfNeeded({ timeout: Math.max(1, max * 1000 - elapsed()) });
    checkActive();
    const box = await locator.boundingBox();
    if (!box) throw new Error(`Cannot press invisible element: ${value}`);
    checkActive();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    checkActive();
    return page.mouse.down();
  }
  if (kind === "up") return page.mouse.up();
  const { from, to, ms } = value;
  await page.mouse.move(...from);
  checkActive();
  const drag = entry.drag = { downMs: elapsed(), moveMs: [], upMs: null };
  await page.mouse.down();
  const dragStart = performance.now();
  const moves = new Set();
  let moveError;
  // Chromium may acknowledge a move at the next display refresh. Allow a few
  // in flight so dispatch stays at 8 ms; skip ticks when it falls behind.
  for (let due = Math.min(8, ms); ;) {
    await pause(dragStart + due - performance.now());
    checkActive();
    if (moveError) throw moveError;
    const fraction = Math.min(1, (performance.now() - dragStart) / ms);
    if (fraction === 1 && moves.size >= 4) {
      await Promise.all(moves);
      checkActive();
      if (moveError) throw moveError;
    }
    if (moves.size < 4) {
      drag.moveMs.push(elapsed());
      const move = page.mouse.move(from[0] + (to[0] - from[0]) * fraction, from[1] + (to[1] - from[1]) * fraction)
        .catch(error => { moveError ??= error; }).finally(() => moves.delete(move));
      moves.add(move);
    }
    if (fraction === 1) break;
    due = Math.min(ms, Math.max(due + 8, (Math.floor((performance.now() - dragStart) / 8) + 1) * 8));
  }
  await Promise.all(moves);
  if (moveError) throw moveError;
  checkActive();
  drag.upMs = elapsed();
  await page.mouse.up();
}

async function stopCapture() {
  if (recording) {
    recording = false;
    await bounded(cdp.send("Page.stopScreencast"), 2000, "Stop screencast");
  }
}

try {
  browser = await chromium.launch({ args: gpu ? ["--use-angle=metal", "--enable-gpu-rasterization", "--ignore-gpu-blocklist"] : [] });
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1,
    ...(scheme ? { colorScheme: scheme } : {}) });
  page.on("pageerror", error => { pageErrors.push(String(error)); console.warn("Page error:", error.message); });
  page.on("console", message => {
    if (message.type() === "error") { pageErrors.push(message.text()); console.warn("Console error:", message.text()); }
  });
  const response = await page.goto(u.href, { waitUntil: "load" });
  if (response && !response.ok()) throw new Error(`Could not load ${u.href}: ${response.status()}`);
  await bounded(page.evaluate(() => document.fonts.ready), 30000, "Fonts readiness");
  try { await page.waitForSelector("html[data-ready]", { state: "attached", timeout: 4000 }); }
  catch (error) {
    if (error.name !== "TimeoutError") throw error;
    ready = false;
    console.warn(`Warning: html[data-ready] timed out after 4 s on ${u.href}; continuing`);
  }
  renderer = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2") || canvas.getContext("webgl");
    if (!gl) return "WebGL unavailable";
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    const name = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : "UNMASKED_RENDERER_WEBGL unavailable";
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return name;
  });
  console.log(`WebGL renderer (--gpu ${gpu}): ${renderer}`);
  await pause(300);

  cdp = await page.context().newCDPSession(page);
  cdp.on("Page.screencastFrame", event => {
    // Ack immediately, even for a frame received while stopping.
    const ack = cdp.send("Page.screencastFrameAck", { sessionId: event.sessionId }).catch(error => {
      if (accepting) fail(error);
    }).finally(() => pendingAcks.delete(ack));
    pendingAcks.add(ack);
    if (!accepting) return;
    const timestamp = event.metadata?.timestamp;
    if (!Number.isFinite(timestamp)) {
      fail(new Error("CDP frame is missing its real timestamp"));
      return;
    }
    if (frames.length && timestamp < frames.at(-1).timestamp) outOfOrderFrames++;
    // Defer JPEG decoding and disk writes until capture is over.
    frames.push({ timestamp, receivedMs: elapsed(), data: event.data });
    firstFrame();
  });
  start = performance.now();
  origin = (performance.timeOrigin + start) / 1000;
  accepting = true;
  const limit = new Promise(resolve => {
    const deadline = () => {
      const remaining = max * 1000 - elapsed();
      if (remaining > 0) { timer = setTimeout(deadline, Math.ceil(remaining)); return; }
      capped = true;
      abort.abort();
      resolve();
    };
    timer = setTimeout(deadline, Math.ceil(max * 1000));
  });
  recording = true;
  const started = cdp.send("Page.startScreencast", { format: "jpeg", quality: 90, everyNthFrame: 1, maxWidth: width, maxHeight: height });
  const actions = (async () => {
    await started;
    await initialFrame;
    for (const [index, step] of steps.entries()) {
      checkActive();
      const entry = { index, step, startMs: elapsed(), endMs: null };
      stepTimestamps.push(entry);
      await perform(page, step, entry);
      checkActive();
      entry.endMs = elapsed();
    }
    actionsEndMs = elapsed();
    // A terminal input may resolve before its visual update is composited.
    // An explicit trailing wait already gives the compositor that opportunity.
    const tail = Math.max(0, 120 - (steps.at(-1)?.wait ?? 0));
    if (tail) await pause(tail);
  })().catch(error => {
    if (!abort.signal.aborted) fail(error);
  });
  await Promise.race([actions, limit, captureFailure]);
  end = capped ? max * 1000 : Math.min(elapsed(), max * 1000);
  capped ||= end >= max * 1000;
  clearTimeout(timer);
  abort.abort();
  firstFrame(); // unblock the action task if no frame ever arrived
  try { await stopCapture(); } catch (error) { captureError ??= error; }
  // Accept already queued frames through the stop response, then drain their
  // acknowledgements. Timestamp filtering below enforces the actual cutoff.
  accepting = false;
  try { await bounded(Promise.allSettled([...pendingAcks]), 2000, "Frame acknowledgements"); }
  catch (error) { captureError ??= error; }
  if (captureError) throw captureError;
  // Close before encoding to free GPU/CPU and terminate any action cut short by --max.
  await browser.close();
  browser = undefined;

  // CDP delivery order can differ from presentation order; preserve timestamps.
  frames.sort((a, b) => a.timestamp - b.timestamp);
  if (outOfOrderFrames) console.warn(`Warning: reordered ${outOfOrderFrames} out-of-order CDP frames`);
  const receivedFrameCount = frames.length;
  const rawDuration = end / 1000;
  // Whole CFR frames only. A capped clip must never extend past --max.
  const outputFrames = Math.max(1, Math.min(Math.floor(max * fps + 1e-9), capped
    ? Math.floor(rawDuration * fps + 1e-9) : Math.ceil(rawDuration * fps - 1e-9)));
  const duration = outputFrames / fps;
  const cutoff = origin + rawDuration;
  // Keep the newest pre-start image as a baseline; discard post-cutoff frames.
  const firstPositive = frames.findIndex(frame => frame.timestamp >= origin);
  if (firstPositive > 1) frames.splice(0, firstPositive - 1);
  if (firstPositive === -1 && frames.length > 1) frames.splice(0, frames.length - 1);
  while (frames.length && frames.at(-1).timestamp >= cutoff) frames.pop();
  if (!frames.length) throw new Error("No screencast frames within recording window");
  const intervals = frames.slice(1).map((frame, i) => (frame.timestamp - frames[i].timestamp) * 1000);
  const sorted = [...intervals].sort((a, b) => a - b);
  const delivery = frames.map(frame => frame.receivedMs - (frame.timestamp - origin) * 1000).sort((a, b) => a - b);
  const firstFrameOffsetMs = (frames[0].timestamp - origin) * 1000;
  const durationUs = Math.round(duration * 1e6);
  // Round absolute boundaries once, then subtract; no accumulating rounding error.
  const offsets = frames.map((frame, i) => i === 0 ? 0 : Math.max(0, Math.min(durationUs, Math.round((frame.timestamp - origin) * 1e6))));
  const lines = ["ffconcat version 1.0"];
  let lastFile;
  for (let i = 0; i < frames.length; i++) {
    const hold = (offsets[i + 1] ?? durationUs) - offsets[i];
    if (hold <= 0) continue; // simultaneous timestamps: the later image wins
    const file = `frame-${String(i).padStart(6, "0")}.jpg`;
    writeFileSync(path.join(dir, file), Buffer.from(frames[i].data, "base64"));
    lines.push(`file '${file}'`, "option framerate 1000000", `duration ${(hold / 1e6).toFixed(6)}`);
    lastFile = file;
  }
  if (!lastFile) throw new Error("No positive-duration frames");
  // Concat needs a following packet for the final duration; trim that sentinel.
  lines.push(`file '${lastFile}'`, "option framerate 1000000");
  const list = path.join(dir, "frames.ffconcat");
  writeFileSync(list, lines.join("\n") + "\n");
  mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  outputDir = mkdtempSync(path.join(path.dirname(path.resolve(out)), ".record-"));
  const stagedVideo = path.join(outputDir, "video.mp4");
  execFileSync("/opt/homebrew/bin/ffmpeg", ["-hide_banner", "-loglevel", "error", "-y",
    "-f", "concat", "-safe", "0", "-i", list,
    "-vf", `fps=${fps}:round=up,scale=in_range=auto:out_range=tv,format=yuv420p,pad=ceil(iw/2)*2:ceil(ih/2)*2`,
    "-vsync", "cfr", "-r", String(fps), "-frames:v", String(outputFrames), "-pix_fmt", "yuv420p", "-color_range", "tv",
    "-c:v", "libx264", "-crf", "18", "-movflags", "+faststart", stagedVideo], { stdio: "inherit" });
  const { streams: [encoded] } = JSON.parse(execFileSync("/opt/homebrew/bin/ffprobe", [
    "-v", "error", "-select_streams", "v:0", "-show_entries",
    "stream=nb_frames,duration,r_frame_rate", "-of", "json", stagedVideo], { encoding: "utf8" }));
  if (Number(encoded.nb_frames) !== outputFrames || Math.abs(Number(encoded.duration) - duration) > 1e-5
      || encoded.r_frame_rate !== `${fps}/1`) {
    throw new Error(`Encoded timeline differs from expected ${outputFrames} frames at ${fps} fps: ${JSON.stringify(encoded)}`);
  }
  const report = {
    url: u.href, viewport: { width, height }, scheme: scheme ?? null, fps, gpu, renderer,
    durationSeconds: duration, capturedDurationSeconds: rawDuration, outputFrames, capped,
    encodedDurationSeconds: Number(encoded.duration), encodedFrameCount: Number(encoded.nb_frames),
    recordingStartTimestamp: origin, actionsEndMs, ready, frameCount: frames.length,
    receivedFrameCount, discardedFrameCount: receivedFrameCount - frames.length, firstFrameOffsetMs, outOfOrderFrames,
    meanIntervalMs: intervals.length ? intervals.reduce((sum, n) => sum + n, 0) / intervals.length : null,
    p95IntervalMs: sorted.length ? sorted[Math.ceil(sorted.length * 0.95) - 1] : null,
    longestGapMs: sorted.at(-1) ?? null,
    p95DeliveryMs: delivery[Math.ceil(delivery.length * 0.95) - 1],
    lastFrameHoldMs: Math.max(0, (durationUs - offsets.at(-1)) / 1000),
    frameTimestamps: frames.map(frame => frame.timestamp),
    frameOffsetsMs: offsets.map(us => us / 1000),
    stepTimestamps, pageErrors
  };
  const reportPath = out.replace(/\.mp4$/i, ".json");
  const stagedReport = path.join(outputDir, "report.json");
  writeFileSync(stagedReport, JSON.stringify(report, null, 2) + "\n");
  renameSync(stagedVideo, out);
  renameSync(stagedReport, reportPath);
  console.log(JSON.stringify({ out, reportPath, frameCount: report.frameCount, meanIntervalMs: report.meanIntervalMs,
    p95IntervalMs: report.p95IntervalMs, longestGapMs: report.longestGapMs, durationSeconds: duration, capped }));
} finally {
  clearTimeout(timer);
  abort.abort();
  accepting = false;
  firstFrame();
  try {
    if (recording) await stopCapture().catch(() => {});
    await browser?.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
    if (outputDir) rmSync(outputDir, { recursive: true, force: true });
  }
}
