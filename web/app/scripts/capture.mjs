// Usage: node app/scripts/capture.mjs [--target app|prototype] [output-folder | --out output-folder] [--only name,name]
// Defaults to docs/screens/<target> under the repository root.
// Shoots the review stills in Chromium (GPU) and WebKit, and fails if any page logs a console error.
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile, readdir, lstat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { withApp, appRoot, screensRoot } from './review.mjs';

export const prototypeRoot = fileURLToPath(new URL('../prototypes/look-v2/', import.meta.url)).replace(/\/$/, '');
export { gpuArgs } from "./browsers.mjs";
import { gpuArgs } from "./browsers.mjs";
export function selectTarget(value = 'app') {
  if (!['app', 'prototype'].includes(value)) throw new Error('Expected --target app|prototype');
  return value;
}
export const defaultOutput = target => path.join(screensRoot, target);
export function targetURL(base, target, query = '', route = '') {
  const url = new URL(target === 'prototype' ? 'index.html' : '/', base);
  url.search = query;
  // The app opens the stored library; ?demo seeds the demo speech into an empty one and replays speech for rehearsals.
  if (target === 'app') { url.searchParams.set('demo', ''); url.hash = '/' + route; }
  return url.href;
}
export async function preparePage(page, target) {
  if (target === 'app') await page.addInitScript(() => {
    Object.defineProperty(window, 'lookDemo', { configurable: true, get: () => window.appDemo });
  });
}
export async function requireWorkspace(page, target, timeout = 12000) {
  try {
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1' &&
      !!window.lookDemo && !!document.querySelector('#toolbar'), null, { timeout });
  } catch (error) {
    throw new Error(target + ' workspace not ready: expected html[data-ready="1"], #toolbar and ' +
      (target === 'app' ? 'window.appDemo' : 'window.lookDemo'), { cause: error });
  }
}
// Resolve relative paths against the caller and reject the entire read-only prototype tree,
// including symlink aliases. Check the nearest existing ancestor before creating anything.
export async function outputDirectory(target, supplied) {
  const out = path.resolve(supplied ?? defaultOutput(target));
  let ancestor = out;
  while (!(await exists(ancestor))) ancestor = path.dirname(ancestor);
  const canonical = path.resolve(await realpath(ancestor), path.relative(ancestor, out));
  const protectedRoot = await realpath(prototypeRoot);
  if (canonical === protectedRoot || canonical.startsWith(protectedRoot + path.sep)) throw new Error('Prototype evidence is read-only; choose another output directory');
  await mkdir(out, { recursive: true });
  if (!(await lstat(out)).isDirectory()) throw new Error('Output must be a directory: ' + out);
  return out;
}
export async function withTarget(target, run, snapshot, serve) {
  if (target === 'app') return withApp(run);
  snapshot ??= await snapshotAssets(prototypeRoot);
  const server = createServer(serve ?? ((req, res) => {
    try { assetResponse(snapshot, req, res); }
    catch { if (!res.headersSent) res.writeHead(404); res.end(); }
  }));
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    return await run('http://127.0.0.1:' + server.address().port + '/');
  } finally {
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
  }
}
// Vite serves the live app; fingerprint the source inputs, excluding dependencies,
// generated caches, private samples and unrelated prototype/evidence files.
async function appInventory() {
  const files = new Map(), webRoot = path.resolve(appRoot, '..');
  async function visit(name) {
    const full = path.join(webRoot, name), entry = await lstat(full);
    if (entry.isDirectory()) {
      for (const child of (await readdir(full)).sort()) if (!child.startsWith('.')) await visit(name + '/' + child);
    } else if (entry.isFile()) files.set(name, await readFile(full));
    else throw new Error('Unsupported app input: ' + name);
  }
  for (const name of [
    'app/src', 'app/public', 'app/pwa', 'app/index.html', 'app/vite.config.ts',
    'src', 'package.json', 'package-lock.json', 'tsconfig.json',
    // Explicit public inputs imported by the app; never traverse samples/private.
    '../samples/pitch-en.txt', '../samples/pitch-ms.txt', '../samples/pitch-zh.txt',
    'app/prototypes/blackout-final/scene.ts',
  ]) await visit(name);
  const manifest = [...files].map(([name, bytes]) => ({ name, sha256: digest(bytes), bytes: bytes.length })).sort((a,b) => a.name.localeCompare(b.name));
  return { revision: { sha256: digest(JSON.stringify(manifest)), manifest } };
}
export async function targetSnapshot(target) {
  return target === 'prototype' ? snapshotAssets(prototypeRoot) : appInventory();
}
export async function verifyTarget(target, snapshot) {
  if (target === 'prototype') return verifyAssets(prototypeRoot, snapshot);
  if ((await appInventory()).revision.sha256 !== snapshot.revision.sha256) throw new Error('App inputs changed during evidence capture; rerun on a stable revision');
}

// Shared by both evidence runners. Serve only these immutable bytes; never
// resolve an HTTP request against the changing working tree.
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
async function inventory(root) {
  const files = new Map();
  async function visit(dir, relative = '') {
    for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a,b) => a.name.localeCompare(b.name))) {
      // Research is review output, just like shots; it is not a served page input.
      if (!relative && ['shots', 'research', 'tools', '.git'].includes(entry.name)) continue;
      if (entry.name.startsWith('.') || entry.name.endsWith('.md')) continue;
      const name = relative + entry.name, full = path.join(dir, entry.name);
      if (entry.isDirectory()) await visit(full, name + '/');
      else if (entry.isFile()) files.set('/' + name, await readFile(full));
      else throw new Error('Unsupported asset type: ' + name);
    }
  }
  await visit(root);
  if (!files.has('/index.html')) throw new Error('Missing index.html');
  const manifest = [...files].map(([name, bytes]) => ({ name, sha256: digest(bytes), bytes: bytes.length })).sort((a,b) => a.name.localeCompare(b.name));
  return { files, revision: { sha256: digest(JSON.stringify(manifest)), manifest } };
}
export async function snapshotAssets(root) {
  const snapshot = await inventory(root);
  await verifyAssets(root, snapshot);
  return snapshot;
}
export async function verifyAssets(root, snapshot) {
  if ((await inventory(root)).revision.sha256 !== snapshot.revision.sha256) throw new Error('Prototype assets changed during evidence capture; rerun both tools on a stable revision');
}
export function assetResponse(snapshot, req, res, transform) {
  const name = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  const key = name === '/' ? '/index.html' : name;
  const bytes = snapshot.files.get(key);
  if (!bytes) throw new Error('Asset not in snapshot: ' + key);
  const mime = { '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.mjs':'text/javascript; charset=utf-8', '.woff2':'font/woff2', '.svg':'image/svg+xml', '.json':'application/json', '.png':'image/png', '.jpg':'image/jpeg', '.webp':'image/webp' };
  const body = transform ? transform(key, bytes) : bytes;
  res.writeHead(200, { 'Content-Type': mime[path.extname(key)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  res.end(body);
}
const exists = async file => {
  try { return await lstat(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
};
// The marker is both an exclusive publication lock and an explicit invalidity
// indicator if the process dies mid-transaction. Keep the previous files until
// all replacements have succeeded; restore in reverse order on any failure.
export async function publishEvidence(out, stage, names, revision, kind, check, move = rename) {
  const marker = path.join(out, '.evidence-incomplete');
  await mkdir(marker);
  const backup = path.join(stage, '.previous'), changes = [];
  let retain = false;
  try {
    await writeFile(path.join(marker, 'transaction.json'), JSON.stringify({ kind, revision: revision.sha256, names, stage }) + '\n');
    // Do not mix separately generated stills and recordings from different revisions.
    const existing = await readdir(out);
    if (existing.includes('capture-log.txt')) {
      const prior = await readFile(path.join(out, 'capture-log.txt'), 'utf8');
      if (prior.match(/^Asset revision: ([a-f0-9]{64})$/m)?.[1] !== revision.sha256) throw new Error('Existing still evidence belongs to another or unknown build');
    }
    if (existing.some(n => n.endsWith('.png')) && !existing.includes('capture-log.txt')) throw new Error('Existing stills have no revision log');
    for (const name of existing.filter(n => /^rec-.*\.json$/.test(n))) {
      const prior = JSON.parse(await readFile(path.join(out, name), 'utf8'));
      if (prior.evidence?.revision?.sha256 !== revision.sha256) throw new Error('Existing recording belongs to another or unknown build: ' + name);
    }
    if (existing.some(n => /^rec-.*\.mp4$/.test(n) && !existing.includes(n.replace(/\.mp4$/, '.json')))) throw new Error('Existing recording has no revision report');
    // A partial --only run must not leave unselected PNGs from an unknown
    // revision beside its newly certified files.
    if (kind === 'capture' && existing.some(n => n.endsWith('.png') && !names.includes(n))) {
      const prior = await readFile(path.join(out, 'capture-log.txt'), 'utf8');
      if (prior.match(/^Asset revision: ([a-f0-9]{64})$/m)?.[1] !== revision.sha256) throw new Error('Unselected stills belong to a different or unknown revision');
    }
    for (const name of existing.filter(n => n.endsWith('.mp4') && !/^rec-/.test(n))) {
      const prior = JSON.parse(await readFile(path.join(out, name.replace(/\.mp4$/, '.json')), 'utf8'));
      if (prior.evidence?.revision?.sha256 !== revision.sha256) throw new Error('Existing clip belongs to another or unknown build: ' + name);
    }
    const other = kind === 'capture' ? existing.filter(n => /^rec-.*\.json$/.test(n)) : ['capture-log.txt'];
    if (kind === 'capture' && existing.some(n => /^rec-.*\.mp4$/.test(n) && !existing.includes(n.replace(/\.mp4$/, '.json')))) throw new Error('Existing recording is missing its revision report');
    if (kind === 'recordings' && existing.some(n => n.endsWith('.png')) && !existing.includes('capture-log.txt')) throw new Error('Existing stills are missing their revision log');
    for (const name of other) {
      const file = path.join(out, name);
      if (!(await exists(file))) continue;
      const data = await readFile(file, 'utf8');
      const hash = kind === 'capture' ? JSON.parse(data).evidence?.revision?.sha256 : data.match(/^Asset revision: ([a-f0-9]{64})$/m)?.[1];
      if (hash !== revision.sha256) throw new Error('Existing counterpart evidence has a different or unknown asset revision; use a fresh output directory');
    }
    // A matching revision alone is insufficient if a prior publication was
    // externally damaged or contains reports from different runs.
    if (kind === 'capture' && other.length) {
      const reports = await Promise.all(other.map(async name => JSON.parse(await readFile(path.join(out, name), 'utf8'))));
      const set = reports[0].evidence?.set;
      if (!set || set.videos?.length !== 6 || reports.length !== 6 ||
          reports.some(r => JSON.stringify(r.evidence?.set) !== JSON.stringify(set)) ||
          digest(JSON.stringify({ revision: revision.sha256, videos: set.videos })) !== set.id) throw new Error('Existing recording set is incomplete or inconsistent');
      const expectedReports = set.videos.map(v => v.name.replace(/\.mp4$/, '.json')).sort();
      if (JSON.stringify([...other].sort()) !== JSON.stringify(expectedReports)) throw new Error('Existing recording manifest differs from reports');
      for (const { name, sha256 } of set.videos) {
        if (!/^rec-[a-z-]+\.mp4$/.test(name) || digest(await readFile(path.join(out, name))) !== sha256) throw new Error('Existing recording hash mismatch: ' + name);
      }
    }
    if (kind === 'recordings' && existing.includes('capture-log.txt')) {
      const prior = await readFile(path.join(out, 'capture-log.txt'), 'utf8');
      const files = JSON.parse(prior.match(/^Published files: (.*)$/m)?.[1] ?? 'null');
      if (!Array.isArray(files) || files.length !== 35 || !/^Capture scope: full$/m.test(prior) || !/^Total console errors: 0$/m.test(prior) ||
          JSON.stringify(files.map(f=>f.name).sort()) !== JSON.stringify(existing.filter(n=>n.endsWith('.png')).sort())) throw new Error('Existing still set is incomplete; run full capture first');
      for (const { name, sha256 } of files) {
        if (!/^[a-z0-9-]+\.png$/.test(name) || digest(await readFile(path.join(out, name))) !== sha256) throw new Error('Existing still hash mismatch: ' + name);
      }
    }
    await mkdir(backup);
    for (const name of names) {
      const prior = await exists(path.join(out, name));
      if (kind === 'record' && prior) throw new Error('Recording output already exists: ' + name);
      if (prior && !prior.isFile()) throw new Error('Destination is not a regular file: ' + name);
      if (!(await exists(path.join(stage, name)))?.isFile()) throw new Error('Missing staged file: ' + name);
    }
    for (const name of names) {
      check();
      const change = { name, backed: false, installed: false };
      changes.push(change);
      if (await exists(path.join(out, name))) {
        await move(path.join(out, name), path.join(backup, name));
        change.backed = true;
      }
      check();
      await move(path.join(stage, name), path.join(out, name));
      change.installed = true;
    }
    check();
  } catch (error) {
    for (const c of changes.reverse()) {
      try {
        if (c.installed) await rm(path.join(out, c.name));
        if (c.backed) await rename(path.join(backup, c.name), path.join(out, c.name));
      } catch (rollbackError) {
        retain = true;
        console.error('Rollback failed:', rollbackError);
      }
    }
    if (retain) {
      error.retainStage = true;
      console.error('INCOMPLETE EVIDENCE: retain marker and backup at ' + marker + ' / ' + stage);
    }
    throw error;
  } finally {
    if (!retain) await rm(marker, { recursive: true, force: true });
  }
}

async function main() {
const { chromium, webkit } = createRequire(new URL('../../package.json', import.meta.url))('playwright');
const { PNG } = createRequire(new URL('../../package.json', import.meta.url))('pngjs');
// Rasterisation can move single edge pixels (text, fractional-height bars) between two screenshots of one frozen frame.
// Same picture means: same size, and at most 0.05% of pixels differ by more than 2% in any channel. A word advancing
// changes thousands of pixels.
function samePicture(a, b) {
  if (a.equals(b)) return true;
  const x = PNG.sync.read(a), y = PNG.sync.read(b);
  if (x.width !== y.width || x.height !== y.height) return false;
  let off = 0;
  for (let i = 0; i < x.data.length; i += 4) {
    if (Math.abs(x.data[i] - y.data[i]) > 5 || Math.abs(x.data[i + 1] - y.data[i + 1]) > 5 || Math.abs(x.data[i + 2] - y.data[i + 2]) > 5) off++;
  }
  return off <= x.width * x.height * 0.0005;
}
const { values, positionals } = parseArgs({ allowPositionals: true, options: { target: { type: 'string' }, out: { type: 'string' }, only: { type: 'string', default: '' } } });
if (positionals.length > 1 || (positionals.length && values.out !== undefined)) throw new Error('Specify one output folder');
const target = selectTarget(values.target);
const only = values.only ? new Set(values.only.split(',')) : null;
let snapshot, out;

const views = {
  laptop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 },
  'ipad-landscape': { viewport: { width: 1180, height: 820 }, deviceScaleFactor: 2, hasTouch: true },
  'ipad-portrait': { viewport: { width: 820, height: 1180 }, deviceScaleFactor: 2, hasTouch: true },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true },
  'phone-320': { viewport: { width: 320, height: 640 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true },
};
// Wait for the actual state, then allow a complete compositor frame.
const painted = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const waitState = (page, predicate, arg) => page.waitForFunction(predicate, arg, { timeout: 12000 });
const settled = page => waitState(page, () => {
  const app = document.querySelector('#app'), top = document.querySelector('#sb-top');
  const val = (el, key) => Number(el.style.getPropertyValue(key));
  const side = Number(document.querySelector('#toggle-sidebar').getAttribute('aria-expanded') === 'true');
  const coach = Number(document.querySelector('#toggle-coach').getAttribute('aria-expanded') === 'true');
  return Math.abs(val(app, '--side') - side) < .0001 && Math.abs(val(app, '--ai') - coach) < .0001
    && !document.querySelector('#col').style.width
    && !document.getAnimations().some(a => a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming().endTime))
    && Number.isFinite(val(top, '--logo'));
});
// For animated stills, run the real application callbacks at a fixed
// 60 Hz. Drive timer deadlines, RAF, Web Animations and CSS transitions
// together; do not fast-forward, restyle or remove the animation effects.
// Native RAF is used only to let layout/painting and observers catch up.
async function animatedStill(page, action) {
  await page.evaluate(action => {
    const nativeRAF = requestAnimationFrame.bind(window);
    const nativeAnimate = Element.prototype.animate;
    let now = 10000, nextId = 1, random = 1;
    const timers = new Map(), frames = new Map(), animations = new Map(), finished = new WeakSet();
    Object.defineProperty(performance, 'now', { configurable: true, value: () => now });
    Math.random = () => {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
      return random / 4294967296;
    };
    const schedule = (fn, delay, args, repeat) => {
      const id = nextId++, ms = Math.max(repeat ? 1 : 0, Number(delay) || 0);
      timers.set(id, { fn, args, due: now + ms, repeat: repeat ? ms : 0 });
      return id;
    };
    window.setTimeout = (fn, delay, ...args) => schedule(fn, delay, args, false);
    window.setInterval = (fn, delay, ...args) => schedule(fn, delay, args, true);
    window.clearTimeout = window.clearInterval = id => timers.delete(id);
    window.requestAnimationFrame = fn => { const id = nextId++; frames.set(id, fn); return id; };
    window.cancelAnimationFrame = id => frames.delete(id);
    Element.prototype.animate = function(...args) {
      const a = nativeAnimate.apply(this, args);
      animations.set(a, now);
      return a;
    };
    function sync() {
      // Style flush creates CSS transitions from this tick's DOM changes.
      document.documentElement.getBoundingClientRect();
      const live = new Set(document.getAnimations());
      for (const a of live) if (!animations.has(a) && !finished.has(a) && a.playState !== 'finished') animations.set(a, now);
      for (const [a, start] of animations) {
        if (a.playState === 'idle') { animations.delete(a); continue; }
        const end = a.effect?.getComputedTiming().endTime;
        if (!Number.isFinite(end)) throw new Error('Unexpected infinite animation in still');
        const time = Math.max(0, now - start);
        if (time >= end) { a.finish(); finished.add(a); animations.delete(a); continue; }
        a.pause();
        a.currentTime = time;
      }
    }
    const paint = () => new Promise(resolve => nativeRAF(resolve));
    const step = async target => {
      for (;;) {
        const next = [...timers].filter(([,t]) => t.due <= target).sort((a,b) => a[1].due-b[1].due || a[0]-b[0])[0];
        if (!next) break;
        const [id,t] = next;
        now = t.due;
        if (t.repeat) t.due += t.repeat; else timers.delete(id);
        t.fn(...t.args);
        sync();
      }
      now = target;
      const pending = [...frames];
      for (const [id,fn] of pending) if (frames.delete(id)) fn(now);
      sync();
      await paint();
      sync();
    };
    window.__stillClock = { paint, step, sync, get now() { return now; } };
    if (action === 'rehearse') lookDemo.rehearse(); else void lookDemo.blackout();
    sync();
  }, action);
  const phase = await page.evaluate(async action => {
    const clock = window.__stillClock, start = clock.now;
    const count = () => action === 'rehearse' ? document.querySelectorAll('#col .w.said').length : document.querySelectorAll('.bo-track .w').length;
    const target = action === 'rehearse' ? 6 : 7;
    let reached = null;
    for (let i = 1; i <= 480; i++) {
      await clock.step(start + i * 1000 / 60);
      if (count() > target) throw new Error('Passed intended word before capture boundary');
      if (count() === target && reached === null) reached = i;
      // Twelve frame intervals after introduction: caret and letter sweep
      // have progressed, and the live pop/dim/particles are still visible.
      if (reached !== null && i === reached + 12) return { word: target, introducedFrame: reached, captureFrame: i, phaseMs: 200, seed: 1 };
    }
    throw new Error('Animated still did not reach intended word');
  }, action);
  await page.evaluate(async () => {
    await window.__stillClock.paint(); window.__stillClock.sync();
    await window.__stillClock.paint(); window.__stillClock.sync();
    await Promise.all(document.getAnimations().map(a => a.ready.catch(() => {})));
  });
  // Freeze the compositor clock as well, so a CSS transition cannot progress
  // between the before/after state reads and the actual screenshot.
  // WebKit has no CDP; the clock above explicitly pauses and seeks every
  // Web Animation and CSS transition in either engine. The duplicate PNG
  // and state checks below also apply to WebKit.
  if (page.context().browser().browserType().name() === 'chromium') {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Animation.enable');
    await cdp.send('Animation.setPlaybackRate', { playbackRate: 0 });
  } else {
    // WebKit can let a paused CSS transition complete while it takes the screenshot. Write every paused animation's
    // current values into inline style and drop the animation, so the frame cannot move.
    // (commitStyles is unreliable there for CSS transitions, so read the values, switch transitions off, and pin them.)
    await page.evaluate(async () => {
      const kebab = p => p.replace(/[A-Z]/g, c => '-' + c.toLowerCase());
      const pins = [];
      for (const a of document.getAnimations()) {
        const el = a.effect?.target;
        if (a.playState !== 'paused' || !(el instanceof Element)) continue;
        const props = a.transitionProperty ? [a.transitionProperty]
          : [...new Set(a.effect.getKeyframes().flatMap(k => Object.keys(k)).filter(k => !['offset', 'computedOffset', 'easing', 'composite'].includes(k)).map(kebab))];
        const cs = getComputedStyle(el);
        pins.push([el, props.map(p => [p, cs.getPropertyValue(p)])]);
        a.pause();
      }
      for (const [el] of pins) el.style.setProperty('transition', 'none', 'important');
      for (const a of document.getAnimations()) if (a.playState === 'paused') a.cancel();
      for (const [el, values] of pins) for (const [p, v] of values) el.style.setProperty(p, v, 'important');
      await window.__stillClock.paint(); await window.__stillClock.paint(); // let WebKit present the frozen frame
    });
  }
  await page.evaluate(async () => { await window.__stillClock.paint(); });
  return phase;
}

function readState() {
  const $ = s => document.querySelector(s), toolbar = $('#toolbar').getBoundingClientRect();
  const rect = r => [r.x, r.y, r.width, r.height];
  const range = document.createRange();
  const textUnderToolbar = [...document.querySelectorAll('#col p')].some(p => {
    range.selectNodeContents(p);
    return [...range.getClientRects()].some(r => r.width > 0 && r.height > 0 && r.left < toolbar.right && r.right > toolbar.left && r.top < toolbar.bottom && r.bottom > toolbar.top);
  });
  const visual = el => {
    const s = getComputedStyle(el);
    return [s.transform, s.opacity, s.color, s.filter, s.visibility];
  };
  const animated = !!window.__stillClock;
  let phaseState;
  if (animated) {
    const scene = $('.bo-scene'), canvas = $('.bo-sparks');
    let particles = null;
    if (canvas) {
      // Hash actual particle canvas pixels, not only the word counter.
      const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      let hash = 2166136261, visible = 0;
      for (let i = 0; i < data.length; i += 4) if (data[i+3]) {
        hash = Math.imul(hash ^ i ^ data[i+3], 16777619);
        visible++;
      }
      particles = { hash: hash >>> 0, visible };
    }
    phaseState = { clock: window.__stillClock.now, caret: visual(scene ? $('.bo-caret') : $('#col .caret')),
      track: scene ? visual($('.bo-track')) : null, scene: scene ? visual(scene) : null,
      words: [...document.querySelectorAll(scene ? '.bo-track .w' : '#col .w.said')].map(w => ({
        text: w.dataset.spoken, style: visual(w), letters: [...w.querySelectorAll('.l')].map(visual),
        miss: w.classList.contains('miss'), tag: w.querySelector('.heard') ? visual(w.querySelector('.heard')) : null })),
      meter: [...document.querySelectorAll('#listening .meter i')].map(e => getComputedStyle(e).height),
      particles };
  }
  return { scheme: document.documentElement.dataset.scheme, engine: document.documentElement.dataset.engine,
    font: document.fonts.status === 'loaded' && [...document.fonts].some(f => f.family.includes('Lexend') && f.status === 'loaded') && ![...document.fonts].some(f => f.status === 'error'),
    width: innerWidth, height: innerHeight, dpr: devicePixelRatio, toolbar: rect(toolbar), slab: rect($('#slab').getBoundingClientRect()),
    side: Number($('#toggle-sidebar').getAttribute('aria-expanded') === 'true'), coach: Number($('#toggle-coach').getAttribute('aria-expanded') === 'true'),
    scroll: $('#script').scrollTop, textUnderToolbar, menu: !$('#more-menu').hidden, logo: Number($('#sb-top').style.getPropertyValue('--logo')),
    mode: $('#app').dataset.mode ?? '', misses: document.querySelectorAll('#col .w.miss').length, said: document.querySelectorAll('#col .w.said').length,
    blackoutWords: document.querySelectorAll('.bo-track .w').length, phaseState,
    accountMenu: (() => {
      const menu = $('#account-menu'), s = getComputedStyle(menu), r = menu.getBoundingClientRect();
      return $('#account').getAttribute('aria-expanded') === 'true' && !menu.hidden
        && s.visibility === 'visible' && s.display !== 'none' && Number(s.opacity) === 1
        && r.width > 0 && r.height > 0;
    })() };
}
const actions = {
  menu: async page => {
    await page.click('#more'); await page.mouse.move(700, 700);
    await waitState(page, () => !document.querySelector('#more-menu').hidden && document.querySelector('#more').getAttribute('aria-expanded') === 'true');
    await settled(page);
  },
  logo: async page => {
    await page.evaluate(() => lookDemo.logo(true));
    await waitState(page, () => Number(document.querySelector('#sb-top').style.getPropertyValue('--logo')) === 1 && document.querySelector('#account').inert);
    await settled(page);
  },
  rehearse: page => animatedStill(page, 'rehearse'),
  blackout: page => animatedStill(page, 'blackout'),
  accountMenu: async page => {
    await page.evaluate(() => lookDemo.layout('side'));
    await settled(page);
    await page.click('#account');
    await waitState(page, () => !document.querySelector('#account-menu').hidden
      && document.querySelector('#account').getAttribute('aria-expanded') === 'true');
    await settled(page);
  },
};
// The slab's top-left corner: account glass, the rounded corner, and the bevel running down the left edge.
const bevelClip = async page => {
  const r = await page.locator('#slab').boundingBox();
  return { x: r.x - 120, y: 0, width: 420, height: 300 };
};
// Use integer CSS-pixel edges, clamped independently. Both engines then
// produce the same physical-pixel rectangle for the same toolbar geometry.
const paddedToolbar = p => async page => {
  const r = await page.locator('#toolbar').boundingBox();
  if (!r) throw new Error('Toolbar is not visible');
  const { width, height } = page.viewportSize();
  const x = Math.max(0, Math.floor(r.x - p)), y = Math.max(0, Math.floor(r.y - p));
  const right = Math.min(width, Math.ceil(r.x + r.width + p));
  const bottom = Math.min(height, Math.ceil(r.y + r.height + p));
  return { x, y, width: right - x, height: bottom - y };
};
const toolbarClip = paddedToolbar(36), phoneToolbarClip = paddedToolbar(24);

const shots = [];
for (const scheme of ['light', 'dark']) {
  shots.push({ name: `laptop-${scheme}`, engine: 'chromium', view: 'laptop', scheme });
  shots.push({ name: `ipad-landscape-coach-closed-${scheme}`, engine: 'chromium', view: 'ipad-landscape', scheme });
  shots.push({ name: `ipad-landscape-coach-open-${scheme}`, engine: 'chromium', view: 'ipad-landscape', scheme, query: 'layout=coach' });
  shots.push({ name: `phone-${scheme}`, engine: 'chromium', view: 'phone', scheme });
  shots.push({ name: `bevel-3x-${scheme}`, engine: 'chromium', view: 'laptop', scheme, dpr: 3, clip: bevelClip });
  shots.push({ name: `glass-toolbar-3x-${scheme}`, engine: 'chromium', view: 'laptop', scheme, dpr: 3, query: 'scroll=150', clip: toolbarClip });
  shots.push({ name: `webkit-ipad-landscape-coach-closed-${scheme}`, engine: 'webkit', view: 'ipad-landscape', scheme });
  shots.push({ name: `webkit-ipad-landscape-coach-open-${scheme}`, engine: 'webkit', view: 'ipad-landscape', scheme, query: 'layout=coach' });
  shots.push({ name: `webkit-phone-${scheme}`, engine: 'webkit', view: 'phone', scheme });
}
shots.push({ name: 'ipad-portrait-light', engine: 'chromium', view: 'ipad-portrait', scheme: 'light' });
shots.push({ name: 'rehearse-miss-light', engine: 'chromium', view: 'laptop', scheme: 'light', action: 'rehearse' });
shots.push({ name: 'blackout', engine: 'chromium', view: 'laptop', scheme: 'light', action: 'blackout' });
shots.push({ name: 'more-menu-light', engine: 'chromium', view: 'laptop', scheme: 'light', action: 'menu' });
shots.push({ name: 'logo-open-light', engine: 'chromium', view: 'laptop', scheme: 'light', action: 'logo' });
for (const engine of ['chromium', 'webkit']) {
  shots.push({ name: `${engine === 'webkit' ? 'webkit-' : ''}phone-dark-toolbar-scrolled-3x`, engine, view: 'phone', scheme: 'dark', dpr: 3, query: 'scroll=150', clip: phoneToolbarClip });
}
for (const engine of ['chromium', 'webkit']) {
  const prefix = engine === 'webkit' ? 'webkit-' : '';
  for (const [width, view] of [[320, 'phone-320'], [390, 'phone']]) {
    for (const scheme of ['light', 'dark']) {
      shots.push({ name: `${prefix}rehearse-${width}-${scheme}`, engine, view, scheme, action: 'rehearse' });
    }
  }
  shots.push({ name: `${prefix}account-menu-320-dark`, engine, view: 'phone-320', scheme: 'dark', action: 'accountMenu' });
}

const launchers = {
  chromium: () => chromium.launch({ args: gpuArgs }),
  webkit: () => webkit.launch(),
};
const browsers = {}, log = [];
let errorCount = 0, stage, interrupted, retainStage = false;
const signals = ['SIGINT', 'SIGTERM'];
const onSignal = signal => { interrupted ??= signal; process.exitCode = signal === 'SIGINT' ? 130 : 143; };
for (const signal of signals) process.on(signal, onSignal);
const check = () => { if (interrupted) throw new Error(`Interrupted by ${interrupted}`); };
const selected = shots.filter(shot => !only || only.has(shot.name));
function assertState(state, shot) {
  const expected = shot.query?.includes('layout=coach') ? [0, 1] : shot.view === 'laptop' ? [1, 1] : shot.view.startsWith('phone') ? [0, 0] : [1, 0];
  const layout = shot.action === 'rehearse' ? [0, 0] : shot.action === 'accountMenu' ? [1, 0] : expected;
  if (state.scheme !== shot.scheme || state.engine !== '3d' || !state.font || state.width !== views[shot.view].viewport.width
      || state.height !== views[shot.view].viewport.height || state.dpr !== (shot.dpr ?? views[shot.view].deviceScaleFactor)
      || state.side !== layout[0] || state.coach !== layout[1]) throw new Error(`Unexpected page state: ${JSON.stringify(state)}`);
  if (shot.query?.includes('scroll=') && (state.scroll <= 0 || !state.textUnderToolbar)) throw new Error('No script body text under toolbar');
  if (shot.action === 'menu' && !state.menu || shot.action === 'logo' && state.logo !== 1
      || shot.action === 'rehearse' && (state.mode !== 'rehearse' || state.misses !== 1 || state.said !== 6)
      || shot.action === 'blackout' && state.blackoutWords !== 7
      || shot.action === 'accountMenu' && !state.accountMenu) throw new Error(`Action state missing: ${JSON.stringify(state)}`);
}
try {
  if (only && selected.length !== only.size) throw new Error('Unknown --only screenshot name');
  snapshot = await targetSnapshot(target);
  log.push('Asset revision: ' + snapshot.revision.sha256, 'Asset manifest: ' + JSON.stringify(snapshot.revision.manifest), 'Capture scope: ' + (only ? 'partial' : 'full'));
  out = await outputDirectory(target, values.out ?? positionals[0]);
  stage = await mkdtemp(path.join(out, '.capture-'));
  await withTarget(target, async base => {
  console.log(`Capture target: ${target}; server: ${base}; asset revision: ${snapshot.revision.sha256}`);
  for (const shot of selected) {
    check();
    const browser = browsers[shot.engine] ??= await launchers[shot.engine]();
    const view = views[shot.view];
    const context = await browser.newContext({ ...view, deviceScaleFactor: shot.dpr ?? view.deviceScaleFactor, colorScheme: shot.scheme, reducedMotion: 'no-preference' });
    const errors = [];
    let state, clip, failure;
    try {
      const page = await context.newPage();
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
      page.on('requestfailed', request => errors.push(`${request.url()}: ${request.failure()?.errorText}`));
      page.on('response', response => { if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`); });
      await preparePage(page, target);
      const response = await page.goto(targetURL(base, target, `scheme=${shot.scheme}&seed=1${shot.query ? '&' + shot.query : ''}`), { waitUntil: 'load' });
      if (!response?.ok()) throw new Error('Navigation failed');
      await requireWorkspace(page, target, 8000);
      await waitState(page, () => document.fonts.status === 'loaded' && [...document.fonts].some(f => f.family.includes('Lexend') && f.status === 'loaded'));
      // Reapply the requested scroll after fonts and layout settle, since the
      // URL handler can run before the final text metrics are available.
      await settled(page);
      if (shot.query?.includes('scroll=')) await page.evaluate(() => { document.querySelector('#script').scrollTop = Number(new URLSearchParams(location.search).get('scroll')); });
      await painted(page);
      const phase = shot.action ? await actions[shot.action](page) : undefined;
      if (!phase) await painted(page);
      state = await page.evaluate(readState);
      if (phase) state.phase = phase;
      assertState(state, shot);
      clip = shot.clip ? await shot.clip(page) : undefined;
      const screenshotOptions = clip ? { clip } : {};
      const png = await page.screenshot({ path: path.join(stage, shot.name + '.png'), ...screenshotOptions });
      // The frozen animation must produce the exact same actual image, not
      // merely the same DOM counters. Canvas RGB readback at low alpha is
      // implementation-dependent; the visible composite is authoritative.
      if (phase) {
        const confirmation = await page.screenshot(screenshotOptions);
        if (!samePicture(png, confirmation)) {
          // CAPTURE_DEBUG=<folder> keeps both images for a look.
          if (process.env.CAPTURE_DEBUG) { await writeFile(path.join(process.env.CAPTURE_DEBUG, shot.name + '-a.png'), png); await writeFile(path.join(process.env.CAPTURE_DEBUG, shot.name + '-b.png'), confirmation); }
          throw new Error('Frozen animated still changed between screenshots');
        }
        state.pngSha256 = digest(png);
      }
      const expectedWidth = Math.round((clip?.width ?? state.width) * state.dpr), expectedHeight = Math.round((clip?.height ?? state.height) * state.dpr);
      if (png.readUInt32BE(16) !== expectedWidth || png.readUInt32BE(20) !== expectedHeight) throw new Error('Screenshot pixel dimensions differ from clip');
      const after = await page.evaluate(readState);
      if (phase) { after.phase = phase; after.pngSha256 = state.pngSha256; }
      if (JSON.stringify(after) !== JSON.stringify(state)) throw new Error('Visual state changed during screenshot: ' + JSON.stringify(Object.keys(state).filter(k => JSON.stringify(state[k]) !== JSON.stringify(after[k])).map(k => [k,state[k],after[k]])));
    } catch (error) {
      failure = error;
    } finally {
      await context.close();
    }
    errorCount += errors.length;
    log.push(`${shot.name.padEnd(42)} ${shot.engine.padEnd(9)} slab=${state?.engine ?? 'unknown'}  console errors: ${errors.length}${errors.length ? '\n  ' + errors.join('\n  ') : ''}\n  state=${JSON.stringify(state ?? null)} clip=${JSON.stringify(clip ?? null)}${failure ? '\n  FAILED: ' + failure.message : ''}`);
    console.log(log.at(-1));
    if (failure || errors.length) throw failure ?? new Error(`${shot.name}: browser errors`);
  }
  check();
  const fileHashes = await Promise.all(selected.map(async ({name}) => ({ name: name+'.png', sha256: digest(await readFile(path.join(stage,name+'.png'))) })));
  log.push('Published files: ' + JSON.stringify(fileHashes), 'Certification requires no .evidence-incomplete marker.', '', `Total console errors: ${errorCount}`);
  await writeFile(path.join(stage, 'capture-log.txt'), log.join('\n') + '\n');
  await verifyTarget(target, snapshot);
  await publishEvidence(out, stage, [...selected.map(s => s.name + '.png'), 'capture-log.txt'], snapshot.revision, 'capture', check);
  }, snapshot);
} catch (error) {
  retainStage = !!error.retainStage;
  console.error(error);
  console.error(`Total console errors: ${errorCount}; capture failed; evidence was not certified`);
  process.exitCode ||= 1;
} finally {
  try {
    const closed = await Promise.allSettled(Object.values(browsers).map(b => b.close()));
    for (const result of closed) {
      if (result.status === 'rejected') { console.error(result.reason); process.exitCode = 1; }
    }
  } finally {
    if (stage && !retainStage) await rm(stage, { recursive: true, force: true });
    for (const signal of signals) process.removeListener(signal, onSignal);
  }
}

}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
