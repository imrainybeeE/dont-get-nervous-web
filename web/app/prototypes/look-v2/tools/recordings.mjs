// Usage: node web/app/prototypes/look-v2/tools/recordings.mjs [output-folder | --out output-folder]
// Defaults to shots/latest, relative to the prototype root.
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, lstat, writeFile } from 'node:fs/promises';
import { snapshotAssets, verifyAssets, assetResponse, publishEvidence } from './capture.mjs';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = await realpath(fileURLToPath(new URL('../', import.meta.url)));
const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: 'string' }, 'warn-gaps': { type: 'boolean' } } });
if (positionals.length > 1 || (positionals.length && values.out !== undefined)) throw new Error('Specify one output folder');
const out = path.resolve(root, values.out ?? positionals[0] ?? 'shots/latest');
const previous = path.join(root, 'shots/baseline');
if (out === previous || out.startsWith(previous + path.sep)) throw new Error('The baseline reports are the recording recipes; use a different output folder');
const recorder = path.join(root, 'tools/record.mjs');
const names = ['rec-layout-reversal', 'rec-glass-press', 'rec-logo', 'rec-rehearse', 'rec-blackout'];
const readJSON = async file => JSON.parse(await readFile(file, 'utf8'));
const recipes = [];
for (const name of names) {
  const report = await readJSON(path.join(previous, name + '.json'));
  if (!report.ready || report.capped || report.pageErrors?.length || !report.gpu || report.fps !== 60
      || !report.stepTimestamps?.length || report.stepTimestamps.some((s, i) => s.index !== i || !Number.isFinite(s.endMs))) throw new Error(`Invalid baseline recipe: ${name}`);
  const url = new URL(report.url);
  recipes.push({
    name, resource: url.pathname + url.search + url.hash, viewport: report.viewport,
    scheme: report.scheme, fps: report.fps, steps: report.stepTimestamps.map(entry => entry.step),
    // Allow extra time for input dispatch on a busy machine; never truncate a recipe.
    max: Math.max(8, Math.ceil(report.durationSeconds) + 5),
  });
}
recipes.push({
  name: 'rec-coach-reflow', resource: '/index.html?scheme=light&layout=side',
  viewport: { width: 1440, height: 900 }, scheme: 'light', fps: 60, max: 8,
  steps: [{ wait: 400 }, { click: '#toggle-coach' }, { wait: 1200 }, { click: '#toggle-coach' }, { wait: 1200 }],
});

// Observe the actual recorder page, without driving it or altering its
// animations. The original URL, inputs and waits remain exactly as recorded.
// Samples use the same epoch clock as record.mjs's screencast timestamps.
const observer = String.raw`<script>
(() => {
  const sample = () => {
    const at = (performance.timeOrigin + performance.now()) / 1000;
    const $ = s => document.querySelector(s), app = $('#app'), html = document.documentElement;
    if (!app || !html.dataset.ready) return;
    const expanded = s => $(s)?.getAttribute('aria-expanded') === 'true';
    const font = document.fonts.status === 'loaded' && [...document.fonts].some(f => f.family.includes('Lexend') && f.status === 'loaded') && ![...document.fonts].some(f => f.status === 'error');
    // Actual computed visual properties, not just the semantic word count.
    // Quantization ignores subpixel noise while retaining letter pops, colour,
    // fading, caret travel, glass/menu effects, and spring geometry.
    const visual = [];
    const scene = $('.bo-scene');
    const sampleElements = (selector, group) => {
      [...document.querySelectorAll(selector)].forEach((el, i) => {
        const cs = getComputedStyle(el), r = el.getBoundingClientRect();
        if (cs.display === 'none' || cs.visibility === 'hidden' || r.right <= 0 || r.bottom <= 0 || r.left >= innerWidth || r.top >= innerHeight || !r.width || !r.height) return;
        const color = (cs.color.match(/[\d.]+/g) || []).slice(0,3).map(n => Math.round(Number(n)/12));
        const values = [r.x,r.y,r.width,r.height].map(n => Math.round(n)).concat(Math.round(Number(cs.opacity)*20),color);
        visual.push([group+':'+i, values]);
      });
    };
    if (!scene || Number(getComputedStyle(scene).opacity) < .99) {
      sampleElements('#app,#slab,#col,#toolbar,#sb-top,#logo,#account,#more-menu,.press-lens,#listening,.meter i,#col .caret,#col .w.said,#col .w.said .l,#col .heard,#toast', 'paper');
    }
    if (scene) sampleElements('.bo-scene,.bo-stage,.bo-line,.bo-track,.bo-caret,.bo-flash,.bo-exit,.bo-track .w,.bo-track .l,.bo-track .heard', 'blackout');
    let particleHash = 0, particlePixels = 0;
    const canvas = $('.bo-sparks');
    if (canvas && canvas.width && canvas.height) {
      const scratch = document.createElement('canvas'); scratch.width = 144; scratch.height = 90;
      const ctx = scratch.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(canvas, 0, 0, 144, 90);
      const pixels = ctx.getImageData(0,0,144,90).data;
      for (let i = 3; i < pixels.length; i += 4) if (pixels[i] >= 15) {
        particlePixels++; particleHash = Math.imul(particleHash ^ i ^ (pixels[i] >> 4), 16777619);
      }
    }
    const data = { at, scheme: html.dataset.scheme, engine: html.dataset.engine, font,
      width: innerWidth, height: innerHeight, dpr: devicePixelRatio,
      side: expanded('#toggle-sidebar'), coach: expanded('#toggle-coach'),
      sidePosition: Number(app.style.getPropertyValue('--side')), coachPosition: Number(app.style.getPropertyValue('--ai')),
      colWidth: $('#col').clientWidth, heldWidth: !!$('#col').style.width, logo: Number($('#sb-top').style.getPropertyValue('--logo')),
      press: $('#more').hasAttribute('data-down'), menu: !$('#more-menu').hidden,
      rehearse: app.dataset.mode === 'rehearse', said: document.querySelectorAll('#col .w.said').length,
      misses: document.querySelectorAll('#col .w.miss').length,
      blackout: !!$('.bo-scene'), words: document.querySelectorAll('.bo-track .w').length, visual, particleHash, particlePixels };
    fetch('/__evidence_sample', { method: 'POST', body: JSON.stringify(data), keepalive: true }).catch(() => {});
  };
  setInterval(sample, 50);
})();
</script>`;
let samples = [], assetErrors = [], snapshot;
const server = createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(req.url.split('?')[0]);
    if (pathname === '/__evidence_sample' && req.method === 'POST') {
      let body = '';
      for await (const chunk of req) { body += chunk; if (body.length > 131072) throw new Error('Oversized sample'); }
      samples.push(JSON.parse(body));
      return res.writeHead(204).end();
    }
    assetResponse(snapshot, req, res, (key, bytes) => {
      if (key !== '/index.html') return bytes;
      const html = bytes.toString('utf8');
      if (!html.includes('</body>')) throw new Error('Missing body end for evidence observer');
      return html.replace('</body>', observer + '</body>');
    });
  } catch (error) {
    assetErrors.push(`${req.url}: ${error.message}`);
    if (!res.headersSent) res.writeHead(404);
    res.end();
  }
});

let stage, interrupted, retainStage = false;
const signals = ['SIGINT', 'SIGTERM'];
const onSignal = signal => { interrupted ??= signal; process.exitCode = signal === 'SIGINT' ? 130 : 143; };

const check = () => { if (interrupted) throw new Error(`Interrupted by ${interrupted}`); };
function run(args) {
  return new Promise((resolve, reject) => {
    // Isolate the recorder and descendants from terminal-wide SIGINT. Drain
    // the current bounded recording on interruption so its finally runs.
    const child = spawn(process.execPath, [recorder, ...args], { stdio: 'inherit', detached: true,
      env: { ...process.env, TMPDIR: stage } });
    const timer = setTimeout(() => {
      // Only the process group created by this spawn is eligible for termination.
      try { process.kill(-child.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') console.error(error); }
    }, 90000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`record.mjs exited with ${signal ?? code}`));
    });
  });
}

// Decode the *published video candidate*, rather than assuming the timestamp
// list guarantees useful image content. Downsample to retain text and caret
// changes while avoiding full-resolution decoded buffers.
export async function videoChanges(file, fps, expected) {
  const width = 480, height = 300, frameBytes = width * height * 3;
  const child = spawn('/opt/homebrew/bin/ffmpeg', ['-v','error','-i',file,'-an','-vf',`scale=${width}:${height}:flags=area,format=rgb24`,'-f','rawvideo','-pix_fmt','rgb24','pipe:1'], { stdio: ['ignore','pipe','inherit'] });
  const exit = new Promise((resolve,reject) => { child.once('error',reject); child.once('close',(code,signal) => code === 0 ? resolve() : reject(new Error('Video decode failed: '+(signal ?? code)))); });
  exit.catch(() => {}); // a spawn error can arrive before stdout closes
  const timeout = setTimeout(() => child.kill('SIGKILL'), 30000);
  let pending = Buffer.alloc(0), previous, count = 0;
  const changes = [];
  try {
    for await (const chunk of child.stdout) {
      pending = Buffer.concat([pending,chunk]);
      let offset = 0;
      while (pending.length-offset >= frameBytes) {
        const frame = pending.subarray(offset,offset+frameBytes);
        if (previous) {
          let pixels = 0, sum = 0;
          for (let i=0; i<frameBytes; i+=3) {
            const d = Math.max(Math.abs(frame[i]-previous[i]), Math.abs(frame[i+1]-previous[i+1]), Math.abs(frame[i+2]-previous[i+2]));
            if (d >= 6) { pixels++; sum += d; }
          }
          if (pixels >= 4 && sum >= 28) changes.push({ ms: count*1000/fps, pixels, sum });
        }
        previous = Buffer.from(frame);
        count++;
        offset += frameBytes;
      }
      pending = pending.subarray(offset);
    }
    await exit;
  } catch (error) { child.kill(); await exit.catch(() => {}); throw error; }
  finally { clearTimeout(timeout); }
  if (pending.length || count !== expected) throw new Error(`Decoded ${count} frames, expected ${expected}`);
  return changes;
}
function changedVisual(a,b) {
  if (a.particleHash !== b.particleHash && Math.max(a.particlePixels,b.particlePixels) >= 2) return true;
  const previous = new Map(a.visual);
  if (a.visual.length !== b.visual.length) return true;
  return b.visual.some(([key, values]) => {
    const old = previous.get(key);
    return !old || values.some((value,i) => Math.abs(value-old[i]) >= (i < 4 ? 2 : 1));
  });
}
export function fullMotion(report, samples, changes) {
  const duration = report.capturedDurationSeconds*1000;
  const offsets = report.frameOffsetsMs, decoded = changes.map(x => x.ms);
  if (samples.length < 5 || samples[0].ms > 60 || samples.at(-1).ms < duration-150 ||
      samples.some((s,i) => !Number.isFinite(s.ms) || !Array.isArray(s.visual) || s.visual.some(([,v])=>v.some(n=>!Number.isFinite(n))) || (i && (s.ms<=samples[i-1].ms || s.ms-samples[i-1].ms > 160)))) throw new Error('Insufficient continuous visual observations');
  const moving = [];
  for (let i=1;i<samples.length;i++) if (changedVisual(samples[i-1],samples[i])) {
    const a = Math.max(0,samples[i-1].ms), b = Math.min(duration,samples[i].ms);
    if (b>a) moving.push([a,b]);
  }
  if (!moving.length) throw new Error('No visible motion observed');
  const overlap = (a,b) => moving.reduce((n,[x,y]) => n+Math.max(0,Math.min(b,y)-Math.max(a,x)),0);
  const inspect = (times, type) => {
    const boundaries = [0,...times.filter(t=>t>0 && t<duration),duration];
    const gaps = [];
    for (let i=1;i<boundaries.length;i++) {
      const a=boundaries[i-1], b=boundaries[i], active=overlap(a,b);
      if (b-a >= 150) gaps.push({startMs:Math.round(a),endMs:Math.round(b),gapMs:Math.round(b-a),movingMs:Math.round(active)});
      // The tolerance covers the two 50ms uncertainty edges of a visual
      // sample. A long gap with sustained observed motion is never static.
      if (b-a > 150 && active > 120) gap(`Missing ${type} during observed motion: ${a.toFixed(0)}–${b.toFixed(0)}ms (${active.toFixed(0)}ms moving)`);
    }
    // Catch sustained sparse delivery even when no individual gap is huge.
    let windows=0, minimum=Infinity;
    for (let a=0;a<duration;a+=50) {
      const b=Math.min(duration,a+300), active=overlap(a,b);
      if (active<200) continue;
      const count=times.filter(t=>t>=a&&t<=b).length;
      const min=type==='screencast frames' ? Math.floor(active/50) : Math.floor(active/100);
      if(count<min) gap(`Sparse ${type} at ${a.toFixed(0)}–${b.toFixed(0)}ms: ${count} < ${min}`);
      windows++; minimum=Math.min(minimum,count);
    }
    return { gaps, movingWindows:windows, minimumFramesPerMovingWindow:Number.isFinite(minimum)?minimum:null };
  };
  return { observedMotionMs:Math.round(overlap(0,duration)), sampleCount:samples.length,
    delivered:inspect(offsets,'screencast frames'), encoded:inspect(decoded,'decoded image changes'),
    decodedChanges:changes.length };
}
// --warn-gaps: CDP screencast only delivers frames on repaint, so a gap can be the recorder, not the page.
// Record such gaps as warnings in the report instead of refusing the set; review those clips by eye.
const lenient = !!values['warn-gaps'];
let gapWarnings = [];
function gap(msg) { if (!lenient) throw new Error(msg); gapWarnings.push(msg); }
function validate(report, recipe, url, changes) {
  gapWarnings = [];
  const fail = msg => { throw new Error(msg); };
  const { steps, fps, viewport, scheme, name } = recipe;
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  if (!report.ready || report.capped || !report.gpu || report.fps !== fps || report.scheme !== scheme
      || report.url !== url || !eq(report.viewport, viewport) || !/ANGLE.*Metal/i.test(report.renderer)) fail('Unexpected recorder configuration or readiness');
  if (!Array.isArray(report.pageErrors) || report.pageErrors.length || assetErrors.length) fail(`Page/resource errors: ${JSON.stringify([...report.pageErrors ?? [], ...assetErrors])}`);
  if (report.stepTimestamps?.length !== steps.length) fail('Missing recording steps');
  let end = 0;
  for (const [i, entry] of report.stepTimestamps.entries()) {
    if (entry.index !== i || !eq(entry.step, steps[i]) || !Number.isFinite(entry.startMs) || !Number.isFinite(entry.endMs)
        || entry.startMs < end || entry.endMs < entry.startMs || (steps[i].wait !== undefined && entry.endMs - entry.startMs < steps[i].wait - 5)) fail(`Incomplete or invalid step ${i}`);
    end = entry.endMs;
  }
  const frames = report.frameTimestamps, offsets = report.frameOffsetsMs;
  if (!Number.isFinite(report.recordingStartTimestamp) || !Number.isFinite(report.actionsEndMs) || !Number.isFinite(report.capturedDurationSeconds)
      || !Number.isFinite(report.durationSeconds) || report.actionsEndMs < end || report.capturedDurationSeconds * 1000 + 1 < end
      || report.encodedFrameCount !== report.outputFrames || Math.abs(report.encodedDurationSeconds - report.outputFrames / fps) > 1e-5
      || Math.abs(report.durationSeconds - report.outputFrames / fps) > 1e-5 || !Array.isArray(frames) || !Array.isArray(offsets)
      || frames.length < 2 || frames.length !== report.frameCount || offsets.length !== frames.length || offsets[0] !== 0
      || report.receivedFrameCount !== report.frameCount + report.discardedFrameCount
      || !Number.isInteger(report.outOfOrderFrames) || report.outOfOrderFrames < 0
      || frames.some((t, i) => !Number.isFinite(t) || (i && t < frames[i-1]))
      || offsets.some((t, i) => !Number.isFinite(t) || t < 0 || t > report.durationSeconds * 1000 + 1 || (i && (t < offsets[i-1] || Math.abs(t - Math.max(0, (frames[i]-report.recordingStartTimestamp)*1000)) > 1)))) fail('Inconsistent screencast timeline');
  // A long gap during a static hold is normal for CDP. Demand actual frame
  // delivery after each action, rather than judging overall average FPS.
  const transitions = [];
  for (const [i, entry] of report.stepTimestamps.entries()) {
    if (entry.step.wait !== undefined) continue;
    const next = report.stepTimestamps.slice(i+1).find(s => s.step.wait === undefined);
    const limit = Math.min(entry.endMs + 400, next?.startMs ?? end);
    const window = limit - entry.startMs;
    const delivered = offsets.filter(t => t >= entry.startMs && t <= limit);
    const boundaries = [entry.startMs, ...delivered, limit];
    const maxGapMs = Math.max(...boundaries.slice(1).map((t, j) => t - boundaries[j]));
    transitions.push({ index: i, frames: delivered.length, windowMs: Math.round(window), maxGapMs: Math.round(maxGapMs) });
    // At least one third of the target cadence, and no quarter-second
    // freeze masked by repeated CFR frames during an input transition.
    if (window >= 150 && (delivered.length < Math.floor(window * fps / 3000) || maxGapMs > 150)) {
      fail(`Insufficient transition coverage after step ${i}: ${delivered.length} frames, ${Math.round(maxGapMs)}ms maximum gap`);
    }
  }
  const ordered = samples.sort((a,b) => a.at-b.at).map(s => ({ ...s, ms: Math.round((s.at-report.recordingStartTimestamp)*1000) }));
  const within = ordered.filter(s => s.ms >= -250 && s.ms <= report.capturedDurationSeconds*1000);
  if (within.length < 5 || within.some(s => s.engine !== '3d' || !s.font || s.scheme !== scheme || s.width !== viewport.width || s.height !== viewport.height || s.dpr !== 1)) fail('Missing samples or font/rendering/viewport readiness changed');
  const initial = within.filter(s => s.ms < report.stepTimestamps[0].endMs);
  const final = within.filter(s => s.ms >= end-350);
  const has = (list, predicate) => list.some(predicate);
  const main = s => s.side && s.coach && s.sidePosition === 1 && s.coachPosition === 1;
  const sheet = s => !s.side && !s.coach;
  const windows = report.stepTimestamps.map((entry, i) => within.filter(s => s.ms >= entry.startMs-20 && s.ms < (report.stepTimestamps.slice(i+1).find(e => e.step.wait === undefined)?.startMs ?? end)));
  if (name === 'rec-layout-reversal' && !(has(initial, main) && has(windows[1], sheet) && has(windows[3], main) && has(windows[5], sheet) && has(final, main))) fail('Layout reversal states missing');
  if (name === 'rec-glass-press' && !(has(initial, s => !s.press && !s.menu) && has(windows[1], s => s.press) && has(final, s => !s.press && s.menu))) fail('Glass press or resulting menu missing');
  if (name === 'rec-logo' && !(has(initial, s => s.logo === 0) && has(windows[1], s => s.logo === 1) && has(final, s => s.logo === 0))) fail('Logo open/close states missing');
  if (name === 'rec-rehearse' && !(has(initial, main) && has(within, s => s.rehearse && s.misses === 1 && s.said >= 4))) fail('Rehearsal/miss state missing');
  if (name === 'rec-blackout' && !(has(initial, s => !s.blackout) && has(windows[1], s => s.blackout && s.words >= 4) && has(final, s => !s.blackout))) fail('Blackout entry/exit state missing');
  if (name === 'rec-coach-reflow') {
    const closed = s => s.side && !s.coach && s.coachPosition === 0 && !s.heldWidth;
    const a = initial.find(closed), b = windows[1].find(s => main(s) && !s.heldWidth), c = final.find(closed);
    if (!a || !b || !c || b.colWidth >= a.colWidth || Math.abs(a.colWidth-c.colWidth) > 1) fail(`Coach reflow did not narrow and restore text: ${JSON.stringify({a,b,c, widths: within.map(s => [s.ms,s.coach,s.coachPosition,s.colWidth,s.heldWidth])})}`);
  }
  const warnings = [];
  if (report.outOfOrderFrames) warnings.push(`Recorder corrected ${report.outOfOrderFrames} out-of-order CDP deliveries; sorted timeline and action coverage validated`);
  if (report.discardedFrameCount) warnings.push(`Recorder trimmed ${report.discardedFrameCount} frames outside recording window`);
  const motion = fullMotion(report, within, changes);
  warnings.push(...gapWarnings);
  return { samples: within, transitions, warnings, motion, decodedChanges: changes };
}

async function main() {
for (const signal of signals) process.on(signal, onSignal);
try {
  snapshot = await snapshotAssets(root);
  await mkdir(out, { recursive: true });

  const resolvedOut = await realpath(out), protectedOut = path.join(root, 'shots/baseline');
  if (!(await lstat(out)).isDirectory() || resolvedOut === protectedOut || resolvedOut.startsWith(protectedOut + path.sep)) throw new Error('Invalid or protected output directory');
  stage = await mkdtemp(path.join(out, '.recordings-'));
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  console.log(`Recording server: ${server.address().port}; asset revision: ${snapshot.revision.sha256}`);
  const base = `http://127.0.0.1:${server.address().port}`;
  const validated = [];
  for (const recipe of recipes) {
    check();
    const { name, resource, viewport, scheme, fps, max, steps } = recipe;
    samples = []; assetErrors = [];
    const url = new URL(resource, base).href;
    await run([
        url, path.join(stage, name + '.mp4'), '--gpu',
        '--viewport', `${viewport.width}x${viewport.height}`, '--fps', String(fps), '--max', String(max),
        ...(scheme ? ['--scheme', scheme] : []), '--steps', JSON.stringify(steps),
    ]);
      check();
      const reportPath = path.join(stage, name + '.json');
      const report = await readJSON(reportPath);
      if (!(await stat(path.join(stage, name + '.mp4'))).size) throw new Error(`Empty video: ${name}`);
      const changes = await videoChanges(path.join(stage, name + '.mp4'), fps, report.encodedFrameCount);
      report.evidence = { ...validate(report, recipe, url, changes), revision: snapshot.revision, videoSha256: createHash('sha256').update(await readFile(path.join(stage, name+'.mp4'))).digest('hex'), publication: 'Complete only without .evidence-incomplete marker' };
      for (const warning of report.evidence.warnings) console.warn(`${name}: ${warning}`);
      validated.push({ name, reportPath, report });
      console.log(`${name}: ${report.durationSeconds.toFixed(3)}s, ${report.encodedFrameCount} frames, page errors: 0; motion: ${JSON.stringify(report.evidence.motion)}`);
  }
  check();
  const videos = validated.map(({name,report})=>({name:name+'.mp4',sha256:report.evidence.videoSha256}));
  const setId = createHash('sha256').update(JSON.stringify({revision:snapshot.revision.sha256,videos})).digest('hex');
  for (const {report,reportPath} of validated) {
    report.evidence.set = { id:setId, videos };
    await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n');
  }
  await verifyAssets(root, snapshot);
  await publishEvidence(out, stage, [...recipes.map(r=>r.name+'.mp4'), ...recipes.map(r=>r.name+'.json')], snapshot.revision, 'recordings', check);
} catch (error) {
  retainStage = !!error.retainStage;
  console.error(error);
  console.error('Recording set failed; evidence was not certified');
  process.exitCode ||= 1;
} finally {
  server.closeAllConnections();
  if (server.listening) await new Promise(resolve => server.close(resolve));
  if (stage && !retainStage) await rm(stage, { recursive: true, force: true });
  for (const signal of signals) process.removeListener(signal, onSignal);
}

}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
