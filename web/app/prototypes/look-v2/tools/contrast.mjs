// Usage: node web/app/prototypes/look-v2/tools/contrast.mjs   (from the repo root; needs web/node_modules)
// Checks every text and focus colour against the surface it actually sits on, in light and dark.
// A surface written "a over b" is token a composited over surface b (glass tints are translucent).
import { createServer } from 'node:http';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = await realpath(fileURLToPath(new URL('../', import.meta.url)));
const mime = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.svg': 'image/svg+xml', '.json': 'application/json',
};
const inside = file => file === root || file.startsWith(root + path.sep);
const server = createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(req.url.split('?')[0]);
    const file = await realpath(path.resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname)));
    if (!inside(file)) return res.writeHead(403).end('Forbidden');
    res.writeHead(200, { 'Content-Type': mime[path.extname(file).toLowerCase()] || 'application/octet-stream' });
    res.end(await readFile(file));
  } catch {
    if (!res.headersSent) res.writeHead(404);
    res.end();
  }
});

const SAFARI_GLASS = ['glass-dense over slab'];
const checks = [
  // The desk: sidebar and coach
  ['ink', 'desk', 4.5, 'Sidebar and coach text'],
  ['ink-2', 'desk', 4.5, 'Tabs and document name'],
  ['ink-3', 'desk', 4.5, 'Add tab'],
  ['ink', 'me', 4.5, 'Your messages to the coach'],
  ['accent', 'desk', 3, 'Focus ring on the desk'],
  // The slab: the script
  ['ink', 'slab', 4.5, 'Script text'],
  ['ink-2', 'slab', 4.5, 'Script headings (14 px)'],
  ['ink-3', 'slab', 3, 'Words not yet said (24 px and up)'],
  ['live', 'slab', 4.5, 'The word being said'],
  ['wrong', 'slab', 4.5, 'Wrong word and what was heard (12 px)'],
  ['cue', 'slab', 4.5, 'Stage directions'],
  ['accent', 'slab', 3, 'Focus ring and listening dot on the slab'],
  // Glass on the slab: toolbar, listening strip, menus
  ['ink', 'lg-tint over slab', 4.5, 'Rehearse label, liquid glass (Chromium)'],
  ['ink-2', 'lg-tint over slab', 4.5, 'Toolbar icons, liquid glass (Chromium)'],
  ...SAFARI_GLASS.map(bg => ['ink-2', bg, 4.5, 'Toolbar icons, frosted glass (Safari)']),
  ['ink', 'glass-dense over slab', 4.5, 'Menu items'],
  ['ink-2', 'glass-dense over slab', 3, 'Menu icons'],
  // Glass on the desk: message box, account
  ['ink-3', 'lg-tint over desk', 4.5, 'Message box placeholder (Chromium)'],
  ['ink-3', 'glass-dense over desk', 4.5, 'Message box placeholder (Safari)'],
  ['ink', 'lg-tint over desk', 4.5, 'Account initials (Chromium)'],
];
const names = [...new Set(checks.flatMap(([fg, bg]) => [fg, ...bg.split(' over ')]))];

const over = ([r, g, b, a], bg) => [r, g, b].map((c, i) => c * a + bg[i] * (1 - a));
function surface(spec, colors) {
  const [top, ...rest] = spec.split(' over ');
  const color = colors[top];
  if (!rest.length) {
    if (color[3] !== 1) throw new Error('--' + top + ' is translucent; name what it sits on ("' + top + ' over …")');
    return color.slice(0, 3);
  }
  return over(color, surface(rest.join(' over '), colors));
}
function luminance(rgb) {
  const [r, g, b] = rgb.map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(fg, bg) {
  const a = luminance(over(fg, bg)), b = luminance(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

let browser;
try {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  const lines = [], failures = [];
  let passed = 0;
  for (const scheme of ['light', 'dark']) {
    const url = 'http://127.0.0.1:' + server.address().port + '/index.html?engine=css&scheme=' + scheme;
    const response = await page.goto(url, { waitUntil: 'load' });
    if (!response?.ok()) throw new Error('Could not load ' + url + ': ' + response?.status());
    const colors = await page.evaluate(({ names, scheme }) => {
      const html = document.documentElement;
      if (html.dataset.scheme !== scheme) throw new Error('Scheme ' + scheme + ' was not applied');
      const style = getComputedStyle(html), probe = document.createElement('span');
      probe.hidden = true;
      html.append(probe);
      try {
        return Object.fromEntries(names.map(name => {
          const value = style.getPropertyValue('--' + name).trim();
          if (!value || !CSS.supports('color', value)) throw new Error('Invalid --' + name + ': ' + value);
          probe.style.color = value;
          let computed = getComputedStyle(probe).color;
          let m = computed.match(/^rgba?\(\s*([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\s*\)$/);
          if (m) return [name, [m[1] / 255, m[2] / 255, m[3] / 255, Number(m[4] ?? 1)]];
          m = computed.match(/^color\(srgb\s+([-\d.e+]+)\s+([-\d.e+]+)\s+([-\d.e+]+)(?:\s*\/\s*([\d.e+-]+))?\)$/);
          if (!m) throw new Error('Unsupported colour --' + name + ': ' + computed);
          return [name, [...m.slice(1, 4).map(c => Math.max(0, Math.min(1, Number(c)))), Number(m[4] ?? 1)]];
        }));
      } finally {
        probe.remove();
      }
    }, { names, scheme });
    lines.push(scheme, 'Text / surface'.padEnd(44) + 'Ratio   Min   Result   Where');
    for (const [fg, bg, min, what] of checks) {
      const ratio = contrast(colors[fg], surface(bg, colors));
      const ok = ratio >= min;
      if (ok) passed++;
      else failures.push(scheme + ' ' + fg + ' on ' + bg + ': ' + ratio.toFixed(2) + ' (min ' + min.toFixed(1) + ') — ' + what);
      lines.push((fg + ' on ' + bg).padEnd(44) + ratio.toFixed(2).padStart(5) + '   ' + min.toFixed(1) + '   ' + (ok ? 'PASS' : 'FAIL') + '     ' + what);
    }
    lines.push('');
  }
  lines.push('Summary: ' + failures.length + ' failures, ' + passed + ' passed. Browser errors: ' + errors.length + '.', ...failures, ...errors);
  const output = lines.join('\n') + '\n';
  await writeFile(path.join(root, 'tools/contrast-output.txt'), output);
  process.stdout.write(output);
  process.exitCode = failures.length || errors.length ? 1 : 0;
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  server.closeAllConnections();
  server.close();
}
