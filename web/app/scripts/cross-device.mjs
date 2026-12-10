// Usage: node app/scripts/cross-device.mjs chromium|webkit <output-folder> [screens|workspace|all]
// DEVICES=phone-320,laptop limits the run to those devices.
// Visits the app's screens (Home, New speech, Settings, the Report demo) and the workspace's surfaces (sheets, take
// report, listening strip, notices) on phones, iPads and a laptop in both schemes. Reports horizontal overflow, content
// past the screen edge or clipped, touch targets under 44 px and console errors, and saves a screenshot of each screen.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mkdir } from 'node:fs/promises';
import { withApp } from './review.mjs';
import { launchOptions } from "./browsers.mjs";
const pw = createRequire(new URL('../../package.json', import.meta.url))('playwright');
const engine = process.argv[2] ?? 'chromium';
const out = process.argv[3];
const suite = process.argv[4] ?? 'all';
if (!['chromium', 'webkit'].includes(engine) || !out || !['screens', 'workspace', 'all'].includes(suite)) {
  throw new Error('Usage: cross-device.mjs chromium|webkit <output-folder> [screens|workspace|all]');
}
const core = fileURLToPath(new URL('../../src/', import.meta.url));
await mkdir(out, { recursive: true });
const devices = [
  { name: 'phone-320', viewport: { width: 320, height: 640 }, touch: true },
  { name: 'phone-390', viewport: { width: 390, height: 844 }, touch: true },
  { name: 'ipad-portrait', viewport: { width: 820, height: 1180 }, touch: true },
  { name: 'ipad-landscape', viewport: { width: 1180, height: 820 }, touch: true },
  { name: 'laptop', viewport: { width: 1440, height: 900 }, touch: false },
].filter(d => !process.env.DEVICES || process.env.DEVICES.split(',').includes(d.name));
const findings = [];
const note = (device, screen, what, detail) => { findings.push({ device, screen, what, detail }); console.log(`  ${device} ${screen}: ${what}`, detail ? JSON.stringify(detail).slice(0, 300) : ''); };
// Runs in the page. `roots` names the surfaces to check for content past the screen edge or clipped inside them;
// "sheet" means whichever sheet is open.
const audit = roots => {
  const name = el => (el.getAttribute('aria-label') || el.textContent || el.className || el.tagName).toString().trim().replace(/\s+/g, ' ').slice(0, 30);
  const shown = el => !el.closest('[inert], [hidden]') && getComputedStyle(el).visibility !== 'hidden';
  const small = [];
  for (const el of document.querySelectorAll('button, a[href], input:not([type=hidden]), textarea, [role=switch], [role=radio], summary')) {
    const target = el.matches('input[type=radio]') ? el.closest('label') ?? el : el;
    const r = target.getBoundingClientRect();
    if (!r.width || !r.height || !shown(target)) continue;
    const before = getComputedStyle(target, '::before');
    const extended = before.content !== 'none' && before.position === 'absolute';
    if (!extended && (r.width < 43.5 || r.height < 43.5)) small.push(`${name(target)} ${Math.round(r.width)}×${Math.round(r.height)}`);
  }
  const offscreen = [], clipped = [], missing = [];
  for (const selector of roots) {
    const root = selector === 'sheet'
      ? [...document.querySelectorAll('.slab-sheet, .report-sheet')].find(s => !s.hidden && !s.inert)
      : document.querySelector(selector);
    if (!root || !shown(root)) { missing.push(selector); continue; }
    for (const el of [root, ...root.querySelectorAll('*')]) {
      const r = el.getBoundingClientRect();
      // Skips visually hidden text (1 px boxes) and decoration: only text and controls count as cut off.
      if (r.width <= 1 || r.height <= 1 || !shown(el) || el.closest('svg') && el.tagName !== 'svg') continue;
      const readable = el.matches('button, a, input, textarea, [role]') || [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
      if (readable && (r.left < -0.5 || r.right > innerWidth + 0.5)) offscreen.push(`${name(el)} ${Math.round(r.left)}..${Math.round(r.right)}`);
      const style = getComputedStyle(el);
      const clips = ['hidden', 'clip'].includes(style.overflowX);
      if (clips && el.scrollWidth > el.clientWidth + 1 && style.textOverflow !== 'ellipsis') clipped.push(`${name(el)} ${el.scrollWidth}>${el.clientWidth}`);
    }
  }
  return { overflow: document.documentElement.scrollWidth - innerWidth, small: [...new Set(small)], offscreen: offscreen.slice(0, 6), clipped: clipped.slice(0, 6), missing };
};

/** Home, New speech, Recently deleted, Settings and the Report demo page. */
async function screens(page, base, check, scheme) {
  await page.goto(base + '#/home');
  await page.getByRole('heading', { name: 'Your speeches' }).waitFor({ timeout: 15000 });
  await check('home-first-run');
  await page.getByRole('button', { name: 'English sample' }).click();
  await page.waitForFunction(() => location.hash.startsWith('#/doc/'), null, { timeout: 10000 });
  await page.evaluate(() => { location.hash = '#/home'; });
  await page.locator('.home-document').first().waitFor({ timeout: 10000 });
  await check('home');
  await page.getByRole('button', { name: 'New speech' }).click();
  await check('newdoc-choose');
  await page.getByRole('button', { name: 'Write or paste' }).click();
  await page.getByLabel('Your script', { exact: true }).fill('Plastic in our canteen\n\nGood morning, judges. Every week our canteen throws away three hundred plastic cups.');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Title', { exact: true }).waitFor({ timeout: 10000 });
  await check('newdoc-review');
  await page.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Discard' }).click();
  await page.waitForTimeout(800);
  // Recently deleted shows once something is in it: delete a copy of the sample.
  await page.getByRole('button', { name: 'More' }).first().click();
  await page.getByRole('menuitem', { name: 'Duplicate' }).click();
  await page.getByRole('button', { name: 'More' }).nth(1).waitFor({ timeout: 10000 });
  await page.getByRole('button', { name: 'More' }).nth(1).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await page.locator('.home-deleted').waitFor({ timeout: 10000 });
  await page.locator('.home-deleted').click();
  await check('recently-deleted');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(800);
  for (const section of ['', '/appearance', '/rehearsal', '/ai', '/new-scripts', '/recordings', '/account']) {
    await page.evaluate(hash => { location.hash = hash; }, '#/settings' + section);
    await page.locator('.settings-slab').waitFor({ timeout: 10000 });
    await check('settings' + (section.replace('/', '-') || '-index'));
  }
  for (const take of ['clean', 'miss']) {
    await page.goto(`${base}src/report/demo/index.html?scheme=${scheme}&take=${take}`);
    await page.getByRole('button', { name: 'Close report' }).waitFor({ timeout: 15000 });
    await check('report-' + take);
  }
}

/** The workspace's floating surfaces, on the demo speech: the update notice, the listening strip (live, paused and
 * timed), the take report, the Takes, Script options, Drill a part and Judge round sheets, and the interrupted-take notice. */
async function workspace(page, base, check) {
  const more = async item => { await page.click('#more'); await page.waitForTimeout(300); await page.getByRole('menuitem', { name: item }).click(); await page.waitForTimeout(700); };
  const close = async () => { await page.keyboard.press('Escape'); await page.waitForTimeout(700); };
  const reportOpens = () => page.waitForFunction(() => { const s = document.querySelector('.report-sheet'); return s && !s.hidden && !s.inert; }, null, { timeout: 10000 });
  await page.goto(base + '?demo');
  await page.waitForSelector('#script p', { timeout: 15000 });
  await page.waitForTimeout(800);
  const docHash = await page.evaluate(() => location.hash);
  await check('ws-read', ['#toolbar']);

  // As scripts/wire/update.mjs: a fake waiting worker that reports another open window.
  await page.evaluate(() => {
    const waiting = { state: 'installed', addEventListener() {}, removeEventListener() {}, postMessage(message, [port]) { port.postMessage('DGN_OTHER_WINDOWS'); } };
    window.dispatchEvent(new CustomEvent('dgn:update-ready', { detail: { waiting }, cancelable: true }));
  });
  await check('ws-update', ['.update-notice']);
  await page.getByRole('button', { name: 'Update' }).click();
  await page.waitForTimeout(900);
  await check('ws-update-other-windows', ['.update-notice']);
  await page.getByRole('button', { name: 'Later' }).click();

  await page.click('#rehearse');
  await page.waitForTimeout(3000);
  await check('ws-strip', ['#listening', '#toolbar']);
  await page.click('#pause');
  await check('ws-strip-paused', ['#listening', '#toolbar']);
  await page.click('#pause');
  await page.waitForTimeout(800);
  await page.click('#rehearse');
  await reportOpens();
  await check('ws-report', ['sheet']);
  await close();

  await more('Takes');
  await check('ws-takes', ['sheet']);
  await close();
  await more('Script options');
  const target = page.getByRole('slider', { name: 'Target time' });
  await target.focus(); await target.press('ArrowRight'); await target.press('ArrowRight');
  await page.waitForTimeout(1200);
  await check('ws-options', ['sheet']);
  await close();
  await page.click('#rehearse');
  await page.waitForTimeout(3500);
  await check('ws-strip-timed', ['#listening', '#toolbar']);
  await page.click('#rehearse');
  await reportOpens();
  await check('ws-report-timed', ['sheet']);
  await close();
  await more('Drill a part');
  await check('ws-drill', ['sheet']);
  await close();
  await more('Judge round');
  await page.getByRole('button', { name: 'Ask me a question' }).click();
  await page.waitForSelector('.slab-sheet .sheet-error', { timeout: 8000 });
  await check('ws-judge-no-ai', ['sheet']);
  await close();

  // As scripts/wire/recovery.mjs: outside demo mode, leave a take journal behind the way a crash mid-take would.
  await page.goto(base + docHash);
  await page.waitForSelector('#script p', { timeout: 15000 });
  await page.evaluate(async core => {
    const scriptID = location.hash.split('/')[3];
    const { Backend } = await import('/src/backend/Backend.ts');
    const { LocalRehearsalCheckpointStore } = await import('/@fs' + core + 'Rehearsal/index.ts');
    const { TakeMode } = await import('/@fs' + core + 'RehearsalAnalysis/index.ts');
    const backend = await Backend.open();
    try {
      const session = await backend.createRehearsalSession(scriptID, TakeMode.fullRun, { demo: true, demoSpeed: 40 });
      await session.start();
      await new Promise(resolve => setTimeout(resolve, 300));
      const { recordingSegments: _, ...result } = await session.finish();
      await new LocalRehearsalCheckpointStore(indexedDB).save({
        version: 1, takeID: result.take.id, phase: 'interrupted', cursor: 0, result,
        recordingFileName: undefined, recordingStretches: 0, finishedRecordingParts: undefined,
      });
    } finally { backend.close(); }
  }, core);
  await page.reload();
  await page.waitForSelector('.recovery-title', { timeout: 15000 });
  await check('ws-recovery', ['.recovery']);
}

await withApp(async base => {
  const browser = await pw[engine].launch(launchOptions(pw[engine]));
  try {
    for (const device of devices) for (const scheme of ['light', 'dark']) for (const run of suite === 'all' ? [screens, workspace] : suite === 'screens' ? [screens] : [workspace]) {
      const ctx = await browser.newContext({ viewport: device.viewport, colorScheme: scheme, hasTouch: device.touch, isMobile: device.touch && device.viewport.width < 700 });
      const page = await ctx.newPage();
      const errors = [];
      page.on('console', m => { if (m.type() === 'error' && !/Parameter not found/.test(m.text())) errors.push(m.text()); });
      page.on('pageerror', e => errors.push(String(e)));
      const tag = `${device.name}-${scheme}`;
      const check = async (screen, roots = []) => {
        await page.waitForTimeout(600);
        const result = await page.evaluate(audit, roots);
        if (result.overflow > 0) note(tag, screen, 'horizontal overflow', result.overflow);
        if (device.touch && result.small.length) note(tag, screen, 'small touch targets', result.small);
        if (result.offscreen.length) note(tag, screen, 'past the screen edge', result.offscreen);
        if (result.clipped.length) note(tag, screen, 'clipped content', result.clipped);
        if (result.missing.length) note(tag, screen, 'surface not shown', result.missing);
        await page.screenshot({ path: `${out}/${engine}-${tag}-${screen}.png` });
      };
      try { await run(page, base, check, scheme); }
      catch (error) { note(tag, run.name, 'flow failed', String(error).split('\n')[0]); await page.screenshot({ path: `${out}/${engine}-${tag}-${run.name}-failed.png` }).catch(() => {}); }
      if (errors.length) note(tag, run.name, 'console errors', errors.slice(0, 4));
      await ctx.close();
    }
  } finally { await browser.close(); }
});
console.log(`${engine}: ${findings.length} findings`);
if (findings.length) process.exitCode = 1;
