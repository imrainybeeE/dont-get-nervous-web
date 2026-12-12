// Route screenshot matrix; the review stills live separately in capture.mjs.
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { parseArgs } from "node:util";
import { createRequire } from "node:module";
import { appRoot, settle } from "./review.mjs";
import { selectTarget, defaultOutput, outputDirectory, withTarget, targetURL, preparePage, requireWorkspace, targetSnapshot, verifyTarget, publishEvidence, gpuArgs } from "./capture.mjs";

const { chromium, webkit } = createRequire(new URL("../../package.json", import.meta.url))("playwright");
const schemes = ["light", "dark"];
const viewports = {
  laptop: { width: 1440, height: 900 },
  "ipad-landscape": { width: 1180, height: 820 },
  "ipad-portrait": { width: 820, height: 1180 },
  phone: { width: 390, height: 844 },
};
const engines = { chromium, webkit };
const { values } = parseArgs({
  options: {
    target: { type: "string" },
    out: { type: "string" },
    route: { type: "string", multiple: true },
    scheme: { type: "string", multiple: true },
    viewport: { type: "string", multiple: true },
    engine: { type: "string", multiple: true },
    help: { type: "boolean", short: "h" },
  },
});
const target = selectTarget(values.target);
const source = target === "app" ? await readFile(path.join(appRoot, "src/App.tsx"), "utf8") : "";
// The root workspace can be App.tsx's fallback rather than an explicit table entry.
const routes = target === "prototype" ? ["workspace"] :
  [...new Set(["workspace", ...Array.from(source.matchAll(/["']#\/([\w/-]*)["']\s*:/g), m => m[1] || "workspace")])];
const dimensions = { route: routes, scheme: schemes, viewport: Object.keys(viewports), engine: Object.keys(engines) };
if (values.help) {
  console.log("npm run screens -- [--target app|prototype] [--out folder] [filters] (repeat flags or use comma-separated values)");
  for (const [key, choices] of Object.entries(dimensions)) console.log(`  --${key}: ${choices.join(", ")}`);
  process.exit(0);
}
const selected = Object.fromEntries(Object.entries(dimensions).map(([key, choices]) => {
  const wanted = values[key] ? [...new Set(values[key].flatMap(value => value.split(",").map(v => v.trim())))] : choices;
  for (const value of wanted) if (!choices.includes(value)) throw new Error(`Unknown --${key} "${value}"; choose ${choices.join(", ")}`);
  return [key, wanted];
}));
const escape = value => value.replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const filename = (route, scheme, viewport, engine) => `${engine}-${route.replaceAll("/", "-")}-${scheme}-${viewport}.png`;
const names = [];
let stage, retainStage = false;
const signals = ["SIGINT", "SIGTERM"];
let interrupted;
const onSignal = signal => { interrupted ??= signal; process.exitCode = signal === "SIGINT" ? 130 : 143; };
const check = () => { if (interrupted) throw new Error("Interrupted by " + interrupted); };
for (const signal of signals) process.on(signal, onSignal);
try {
  const snapshot = await targetSnapshot(target);
  const out = await outputDirectory(target, values.out ?? path.join(defaultOutput(target), "screens"));
  stage = await mkdtemp(path.join(out, ".screens-"));
  await withTarget(target, async base => {
    for (const engine of selected.engine) {
      check();
      const browser = await engines[engine].launch(engine === "chromium" ? { args: gpuArgs } : {});
      try {
        for (const viewport of selected.viewport) for (const scheme of selected.scheme) {
          check();
          const context = await browser.newContext({
            viewport: viewports[viewport], deviceScaleFactor: 1, colorScheme: scheme,
            hasTouch: viewport.startsWith("ipad") || viewport === "phone",
          });
          try {
            for (const route of selected.route) {
              check();
              const page = await context.newPage(), errors = [];
              const name = filename(route, scheme, viewport, engine);
              page.on("pageerror", error => errors.push(error.message));
              page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
              page.on("response", response => { if (response.status() >= 400) errors.push(response.status() + " " + response.url()); });
              try {
                await preparePage(page, target);
                const url = targetURL(base, target, "scheme=" + scheme, route === "workspace" ? "" : route);
                const response = await page.goto(url, { waitUntil: "load" });
                if (!response?.ok() && response?.status() !== 304) throw new Error("Could not load " + url);
                if (route === "workspace") await requireWorkspace(page, target);
                else await page.locator("#root > *").first().waitFor({ state: "attached" });
                await page.waitForFunction(s => document.documentElement.dataset.scheme === s, scheme, { timeout: 12000 });
                await settle(page);
                // This is a viewport matrix. Long galleries can exceed the
                // compositor texture limit when captured as one full-page bitmap.
                await page.screenshot({ path: path.join(stage, name), animations: "disabled", caret: "hide" });
              } finally { await page.close(); }
              if (errors.length) throw new Error(name + ": " + errors.join("\n"));
              names.push(name);
              console.log(name + ": zero console errors");
            }
          } finally { await context.close(); }
        }
      } finally { await browser.close(); }
    }
  }, snapshot);
  check();
  const existing = await readdir(out);
  const available = new Set([...existing.filter(n => n.endsWith(".png")), ...names]);
  const groups = [];
  for (const route of routes) for (const viewport of Object.keys(viewports)) {
    const cells = [];
    for (const engine of Object.keys(engines)) for (const scheme of schemes) {
      const name = filename(route, scheme, viewport, engine);
      if (available.has(name)) cells.push(`<figure><figcaption>${escape(engine)} · ${escape(scheme)}</figcaption><a href="${escape(name)}"><img loading="lazy" src="${escape(name)}" alt="${escape(route + " " + viewport + " " + engine + " " + scheme)}"></a></figure>`);
    }
    if (cells.length) groups.push(`<section><h2>${escape(route + " · " + viewport)}</h2><div class="grid">${cells.join("")}</div></section>`);
  }
  await writeFile(path.join(stage, "index.html"), `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Interface screenshot review</title>
<style>body{font:15px system-ui,sans-serif;margin:24px;background:#eee;color:#222}h2{font-size:18px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:12px}figure{margin:0;background:white;padding:10px;border:1px solid #ccc;border-radius:6px}figcaption{margin-bottom:8px;font-weight:600}img{display:block;width:100%;height:auto}section{margin:28px 0}</style>
<h1>Interface screenshot review</h1><p>Click any screenshot to inspect its full resolution.</p>${groups.join("\n")}</html>\n`);
  const published = await Promise.all([...available].sort().map(async name => ({
    name, sha256: createHash("sha256").update(await readFile(path.join(names.includes(name) ? stage : out, name))).digest("hex"),
  })));
  await writeFile(path.join(stage, "capture-log.txt"), `Asset revision: ${snapshot.revision.sha256}\nAsset manifest: ${JSON.stringify(snapshot.revision.manifest)}\nCapture scope: ${Object.keys(dimensions).every(k => selected[k].length === dimensions[k].length) ? "full" : "partial"}\nPublished files: ${JSON.stringify(published)}\nTotal console errors: 0\n`);
  await verifyTarget(target, snapshot);
  await publishEvidence(out, stage, [...names, "index.html", "capture-log.txt"], snapshot.revision, "capture", check);
  console.log(`Wrote ${names.length} screenshots. Index: ${path.join(out, "index.html")}`);
} catch (error) {
  retainStage = !!error.retainStage;
  console.error(error);
  process.exitCode ||= 1;
} finally {
  if (stage && !retainStage) await rm(stage, { recursive: true, force: true });
  for (const signal of signals) process.removeListener(signal, onSignal);
}
