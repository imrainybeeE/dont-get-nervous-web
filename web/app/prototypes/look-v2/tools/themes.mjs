// Usage: node app/prototypes/look-v2/tools/themes.mjs   (from web/)
import { createServer } from 'node:http';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = await realpath(fileURLToPath(new URL('../', import.meta.url)));
const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json' };
const inside = file => file === root || file.startsWith(root + path.sep);
const server = createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
    const candidate = path.resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname));
    if (!inside(candidate)) return res.writeHead(403).end();
    const file = await realpath(candidate);
    if (!inside(file)) return res.writeHead(403).end();
    res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream' });
    res.end(await readFile(file));
  } catch {
    if (!res.headersSent) res.writeHead(404);
    res.end();
  }
});

// Keep the role order and checks synchronized with web/app/src/theme/themes.ts.
const colorRoles = [
  'desk', 'slab', 'paper', 'ink', 'ink2', 'ink3', 'plastic', 'plasticInk',
  'clip', 'clipLight', 'clipShade', 'clipInk', 'controlEdge', 'accent', 'accentInk',
  'said', 'live', 'wrong', 'skipped', 'cue',
];
const checks = [
  ['ink', 'paper', 4.5, 'Script text'],
  ['ink2', 'paper', 4.5, 'Secondary text on the paper'],
  ['ink3', 'paper', 3, 'Quiet text on the paper'],
  ['ink', 'slab', 4.5, 'Text on the slab'],
  ['ink2', 'slab', 4.5, 'Secondary text on the slab'],
  ['ink3', 'slab', 3, 'Quiet text on the slab'],
  ['ink', 'desk', 4.5, 'Text in the sidebar'],
  ['ink2', 'desk', 4.5, 'Secondary text in the sidebar'],
  ['plasticInk', 'plastic', 4.5, 'Labels on buttons'],
  ['clipInk', 'clip', 4.5, 'Label on the main button'],
  ['accentInk', 'accent', 4.5, 'Text on the accent'],
  ['said', 'paper', 4.5, 'Said words'],
  ['live', 'paper', 4.5, 'The word being said'],
  ['wrong', 'paper', 4.5, 'Wrong words'],
  ['skipped', 'paper', 3, 'Skipped words'],
  ['cue', 'paper', 4.5, 'Stage directions'],
  ['accent', 'paper', 3, 'Keyboard focus on the paper'],
  ['accent', 'slab', 3, 'Keyboard focus on the slab'],
  ['controlEdge', 'slab', 3, 'Control edges on the slab'],
  ['controlEdge', 'desk', 3, 'Control edges in the sidebar'],
];
const cssName = role => role.replace(/[A-Z0-9]/g, c => '-' + c.toLowerCase());
const names = colorRoles.map(cssName);
const legacyNames = ['base', 'base-ink-2', 'slab-ink-2', 'cap', 'cap-ink'];

// Port of themes.ts contrast math, including its hex parsing and thresholds.
function channels(hex) {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return undefined;
  const digits = match[1].length === 3 ? [...match[1]].map(d => d + d).join('') : match[1];
  return [0, 2, 4].map(i => Number.parseInt(digits.slice(i, i + 2), 16) / 255);
}
function luminance(hex) {
  const rgb = channels(hex);
  if (!rgb) return Number.NaN;
  const [r, g, b] = rgb.map(c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [la, lb] = [luminance(a), luminance(b)];
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
function hex(rgb) {
  return '#' + rgb.map(c => Math.round(Math.max(0, Math.min(1, c)) * 255).toString(16).padStart(2, '0')).join('');
}
function mix(a, b, weight) {
  const other = channels(b);
  return hex(channels(a).map((c, i) => c * weight + other[i] * (1 - weight)));
}
function over([r, g, b, a], bg) {
  return [r, g, b].map((c, i) => c * a + bg[i] * (1 - a));
}
function solidColors(raw) {
  // An opaque backing is required to flatten alpha over paper.
  if (raw.paper[3] !== 1) throw new Error('Paper itself is translucent; no opaque paper backing specified.');
  return Object.fromEntries(Object.entries(raw).map(([name, color]) => [name, hex(over(color, raw.paper))]));
}
function minimumContrast(color, surfaces) {
  return Math.min(...surfaces.map(surface => contrast(color, surface)));
}
function select(candidates, surfaces) {
  const scored = candidates.map(candidate => ({ ...candidate, score: minimumContrast(candidate.color, surfaces) }));
  // If the requested recipe is impossible, preserve a valid hex palette using
  // the candidate with the best worst-case contrast; explicitly report failure.
  return { choice: scored.find(candidate => candidate.score >= 3) ??
    scored.reduce((best, candidate) => candidate.score > best.score ? candidate : best), scored };
}
// The former mapping is used only for a missing canonical variable. Prefer
// canonical sources when their old aliases are absent, and never replace a
// present role merely to improve its contrast.
function legacyFallback(role, c) {
  const need = name => {
    if (!c[name]) throw new Error('Missing --' + name + ' needed for fallback');
    return c[name];
  };
  const desk = () => c.base ?? need('desk');
  switch (role) {
    case 'desk': return need('base');
    case 'plastic': return need('cap');
    case 'plasticInk': return need('cap-ink');
    case 'ink3': return select(['base-ink-2', 'slab-ink-2', 'ink-2']
      .filter(name => c[name]).map(name => ({ name: '--' + name, color: c[name] })),
      [need('paper'), need('slab'), desk()]).choice.color;
    case 'controlEdge': return select(Array.from({ length: 21 }, (_, i) => ({
      name: (i * 5) + '% ink', color: mix(need('ink'), need('slab'), i / 20),
    })), [need('slab'), desk()]).choice.color;
    case 'clipLight': return mix(need('clip'), '#ffffff', 0.55);
    case 'clipShade': return mix(need('clip'), '#000000', 0.82);
    case 'accentInk': return contrast(need('paper'), need('accent')) >= contrast(need('ink'), need('accent'))
      ? need('paper') : need('ink');
    case 'said': return need('ink');
    case 'live': return need('accent');
    case 'skipped':
    case 'cue': return need('ink-2');
    default: return need(cssName(role));
  }
}

let browser, interrupted = false, browserClosing, serverClosing;
function closeBrowser() {
  if (browser && !browserClosing) browserClosing = browser.close();
  return browserClosing;
}
function closeServer() {
  if (server.listening && !serverClosing) {
    serverClosing = new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    server.closeAllConnections();
  }
  return serverClosing;
}
function stop() {
  interrupted = true;
  process.exitCode = 130;
  void closeServer()?.catch(() => {});
  void closeBrowser()?.catch(() => {});
}
function checkInterrupted() {
  if (interrupted) throw new Error('Interrupted');
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

try {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  checkInterrupted();
  browser = await chromium.launch({ headless: true, handleSIGINT: false, handleSIGTERM: false });
  checkInterrupted();
  const page = await browser.newPage();
  const themes = [], studies = {}, lines = [], failures = [], missing = [], alpha = [], pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') pageErrors.push(message.text()); });
  let passed = 0;
  {
    const theme = { id: 'look-v2', name: 'Quiet desk' };
    for (const scheme of ['light', 'dark']) {
      checkInterrupted();
      await page.emulateMedia({ colorScheme: scheme });
      const url = 'http://127.0.0.1:' + server.address().port + '/index.html?scheme=' + scheme + '&engine=css';
      const response = await page.goto(url, { waitUntil: 'load' });
      if (!response?.ok()) throw new Error('Could not load ' + url);
      const raw = await page.evaluate(({ names, legacyNames, scheme }) => {
        const html = document.documentElement;
        if (html.dataset.scheme !== scheme) throw new Error('Scheme not applied');
        const style = getComputedStyle(html);
        const values = names.map(name => [name, style.getPropertyValue('--' + name).trim()]);
        if (values.some(([, value]) => !value)) {
          values.push(...legacyNames.map(name => [name, style.getPropertyValue('--' + name).trim()]));
        }
        const parent = document.createElement('div'), probe = document.createElement('span');
        parent.hidden = true;
        parent.append(probe);
        html.append(parent);
        function resolveColor(name, value) {
          if (!value || !CSS.supports('color', value)) throw new Error('Invalid --' + name + ': ' + value);
          probe.style.color = value;
          parent.style.color = 'rgb(1, 2, 3)';
          const first = getComputedStyle(probe).color;
          parent.style.color = 'rgb(4, 5, 6)';
          const computed = getComputedStyle(probe).color;
          if (first !== computed) throw new Error('Unresolved --' + name);
          const rgb = computed.match(/^rgba?\(\s*([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\s*\)$/);
          if (rgb) return [Number(rgb[1]) / 255, Number(rgb[2]) / 255, Number(rgb[3]) / 255, Number(rgb[4] ?? 1)];
          probe.style.color = 'rgb(from ' + computed + ' r g b / alpha)';
          const srgb = getComputedStyle(probe).color.match(/^color\(srgb\s+([-\d.e+]+)\s+([-\d.e+]+)\s+([-\d.e+]+)(?:\s*\/\s*([\d.e+-]+))?\)$/);
          if (!srgb) throw new Error('Unsupported color --' + name + ': ' + computed);
          return srgb.slice(1, 4).map(c => Math.max(0, Math.min(1, Number(c)))).concat(Number(srgb[4] ?? 1));
        }
        try {
          return Object.fromEntries(values.filter(([, value]) => value).map(([name, value]) => [name, resolveColor(name, value)]));
        } finally {
          parent.remove();
        }
      }, { names, legacyNames, scheme });
      const label = theme.name + ' / ' + scheme;
      lines.push(label);
      const absent = colorRoles.filter(role => !raw[cssName(role)]);
      for (const role of absent) missing.push(label + ' — --' + cssName(role));
      if (!raw.paper) throw new Error(label + ': missing --paper; the former mapping also requires it.');
      const c = solidColors(raw);
      const palette = {};
      for (const role of colorRoles) {
        const token = cssName(role);
        palette[role] = c[token] ?? legacyFallback(role, c);
        if (!raw[token]) lines.push('MISSING --' + token + '; legacy fallback: ' + palette[role]);
        else if (raw[token][3] !== 1) {
          const detail = '--' + token + ' (alpha ' + raw[token][3] + ') composited over paper: ' + palette[role];
          lines.push(detail);
          alpha.push(label + ' — ' + detail);
        }
      }
      for (const token of legacyNames) if (raw[token] && raw[token][3] !== 1) {
        const detail = 'Legacy --' + token + ' (alpha ' + raw[token][3] + ') composited over paper: ' + c[token];
        lines.push(detail);
        alpha.push(label + ' — ' + detail);
      }
      if (!absent.length) lines.push('Missing roles: none');
      theme[scheme] = palette;
      lines.push('Check'.padEnd(65) + 'Ratio    Min   Result');
      function row(pair, what, ratio, minimum) {
        const ok = ratio >= minimum;
        const description = pair + ' — ' + what;
        lines.push(description.padEnd(65) + ratio.toFixed(2).padStart(5) + '    ' + minimum.toFixed(1) + '   ' + (ok ? 'PASS' : 'FAIL'));
        if (ok) passed++;
        else failures.push(label + ' — ' + description + ': ' + ratio.toFixed(2) + ':1 (min ' + minimum.toFixed(1) + ')');
      }
      for (const [fg, bg, minimum, what] of checks) row(fg + '/' + bg, what, contrast(palette[fg], palette[bg]), minimum);
      lines.push('');
    }
    themes.push(theme);
  }
  lines.push('Summary: ' + failures.length + ' failed checks, ' + passed + ' passed checks.',
    ...failures, '', 'Missing roles: ' + missing.length, ...missing,
    '', 'Alpha tokens: ' + alpha.length, ...alpha,
    '', 'Browser errors: ' + pageErrors.length, ...pageErrors);
  checkInterrupted();
  await writeFile(path.join(root, 'themes.json'), JSON.stringify({ themes, studies }, null, 2) + '\n');
  const report = lines.join('\n') + '\n';
  await writeFile(path.join(root, 'tools/themes-report.txt'), report);
  process.stdout.write(report);
  if (failures.length || pageErrors.length) process.exitCode = 1;
} catch (error) {
  if (!interrupted) { console.error(error); process.exitCode = 1; }
} finally {
  const results = await Promise.allSettled([closeBrowser(), closeServer()]);
  for (const result of results) if (result.status === 'rejected') {
    console.error(result.reason);
    if (!interrupted) process.exitCode = 1;
  }
  process.removeListener('SIGINT', stop);
  process.removeListener('SIGTERM', stop);
}
