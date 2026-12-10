// A real production build served by `vite preview`: the service worker installs, the app opens offline with the
// student's speech, and a second release brings the update notice. A second open window holds the update back with
// the app's own words; Update in the last window reloads into the new release with the speech intact.
// Usage: node app/scripts/wire/release.mjs chromium|webkit (builds and serves on its own; needs no dev server).
// WebKit gets HTTPS with a throwaway certificate: the deployment's CSP upgrades insecure requests, and WebKit applies
// that to http://127.0.0.1 too. Chromium gets HTTP: it won't install a worker from an untrusted certificate.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchOptions } from "../browsers.mjs";

const web = new URL("../../../", import.meta.url).pathname;
const require = createRequire(join(web, "package.json"));
const { chromium, webkit } = require("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
const vite = join(web, "node_modules/.bin/vite");
let fails = 0;
const ok = (label, pass, detail = "") => { if (!pass) fails++; console.log(`${pass ? "ok  " : "FAIL"} ${label}${detail ? "  " + detail : ""}`); };

const secure = engine === webkit;
const out = mkdtempSync(join(tmpdir(), "dgn-release-")), certs = mkdtempSync(join(tmpdir(), "dgn-release-cert-"));
if (secure) execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1",
  "-keyout", join(certs, "key.pem"), "-out", join(certs, "cert.pem")], { stdio: "ignore" });
execFileSync(vite, ["build", "--config", "app/vite.config.ts", "--outDir", out, "--emptyOutDir", "--logLevel", "error"], { cwd: web, stdio: "inherit" });
const port = await new Promise(resolve => { const probe = createServer(); probe.listen(0, "127.0.0.1", () => { const { port } = probe.address(); probe.close(() => resolve(port)); }); });
const server = spawn(vite, ["preview", "--config", "app/vite.config.ts", "--outDir", out, "--port", String(port), "--strictPort", "--host", "127.0.0.1"],
  { cwd: web, stdio: ["ignore", "ignore", "inherit"], env: secure ? { ...process.env, DGN_TLS_CERT: join(certs, "cert.pem"), DGN_TLS_KEY: join(certs, "key.pem") } : process.env });
const base = `${secure ? "https" : "http"}://127.0.0.1:${port}/`;

// The next release: same assets, a changed shell, so the worker's bytes and version change as a real deployment's do.
function release(tag) {
  const html = readFileSync(join(out, "index.html"), "utf8").replace("</head>", `<meta name="dgn-release" content="${tag}"></head>`);
  writeFileSync(join(out, "index.html"), html);
  const prefix = "const __DGN_BUILD__ = ", code = readFileSync(join(out, "sw.js"), "utf8"), end = code.indexOf(";\n");
  const build = JSON.parse(code.slice(prefix.length, end));
  build.digests["/index.html"] = createHash("sha256").update(html).digest("hex");
  build.version = createHash("sha256").update(build.version + tag).digest("hex").slice(0, 24);
  writeFileSync(join(out, "sw.js"), prefix + JSON.stringify(build) + code.slice(end));
}

let browser;
try {
  for (let tries = 0; ; tries++) {
    const up = await new Promise(resolve => { const socket = connect(port, "127.0.0.1", () => { socket.end(); resolve(true); }); socket.on("error", () => resolve(false)); });
    if (up) break;
    if (tries > 100) throw new Error("vite preview did not start");
    await new Promise(r => setTimeout(r, 100));
  }
  browser = await engine.launch(launchOptions(engine));
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ignoreHTTPSErrors: secure });
  const errors = [];
  let offline = false;
  const watch = page => {
    page.on("pageerror", e => errors.push(e.message));
    page.on("console", m => { if (m.type() === "error" && !(offline && /Failed to load resource/.test(m.text()))) errors.push(m.text()); });
    page.on("dialog", d => { errors.push("native dialog: " + d.message()); void d.dismiss(); });
  };
  const page = await context.newPage();
  watch(page);
  const notice = p => p.evaluate(() => document.querySelector(".update-notice")?.textContent ?? null);
  const releaseTag = p => p.evaluate(() => document.querySelector('meta[name="dgn-release"]')?.getAttribute("content") ?? "first");

  await page.goto(base + "#/home");
  const installed = await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 60000 }).then(() => true, () => false);
  ok("the first visit installs the app for offline use", installed);
  await page.getByRole("button", { name: "English sample" }).click();
  await page.waitForSelector("#script p", { timeout: 15000 });
  await page.waitForTimeout(800);
  const opening = (await page.locator("#script p").first().textContent())?.trim() ?? "";
  const speech = page.url();

  offline = true;
  await context.setOffline(true);
  await page.reload();
  const offlineScript = await page.waitForSelector("#script p", { timeout: 15000 }).then(() => page.locator("#script p").first().textContent(), () => "");
  ok("the speech opens offline after a reload", offlineScript?.trim() === opening, JSON.stringify(offlineScript?.slice(0, 40)));
  await page.goto(base + "#/home");
  const offlineCards = await page.waitForSelector(".home-card-slot", { timeout: 15000 }).then(() => page.locator(".home-card-slot").count(), () => 0);
  ok("Home opens offline with the speech on it", offlineCards === 1, `${offlineCards} cards`);
  ok("no update is offered while nothing new is out", (await notice(page)) === null);

  offline = false;
  await context.setOffline(false);
  release("second");
  await page.goto(speech);
  await page.reload();
  const offered = await page.waitForFunction(() => /new version/.test(document.querySelector(".update-notice")?.textContent ?? ""), null, { timeout: 60000 }).then(() => true, () => false);
  ok("a new release brings the update notice", offered, (await notice(page)) ?? "no notice");
  ok("the page still runs the first release until the student chooses", (await releaseTag(page)) === "first");

  const other = await context.newPage();
  watch(other);
  await other.goto(base + "#/home");
  await other.waitForSelector(".home-card-slot", { timeout: 15000 });
  await page.bringToFront();
  await page.getByRole("button", { name: "Update", exact: true }).click();
  const held = await page.waitForFunction(() => /other windows/.test(document.querySelector(".update-notice")?.textContent ?? ""), null, { timeout: 10000 }).then(() => true, () => false);
  ok("another open window holds the update back, in the app's words", held, (await notice(page)) ?? "no notice");
  await other.close();

  await page.getByRole("button", { name: "Update", exact: true }).click();
  const switched = await page.waitForFunction(() => document.querySelector('meta[name="dgn-release"]')?.getAttribute("content") === "second", null, { timeout: 20000 }).then(() => true, () => false);
  ok("Update reloads into the new release", switched, await releaseTag(page).catch(() => "page gone"));
  const after = await page.waitForSelector("#script p", { timeout: 15000 }).then(() => page.locator("#script p").first().textContent(), () => "");
  ok("the speech is intact after the update", after?.trim() === opening, JSON.stringify(after?.slice(0, 40)));
  ok("no notice after the update", (await notice(page)) === null);

  offline = true;
  await context.setOffline(true);
  await page.reload();
  const offlineAgain = await page.waitForSelector("#script p", { timeout: 15000 }).then(() => page.evaluate(() => document.querySelector('meta[name="dgn-release"]')?.getAttribute("content")), () => null);
  ok("the new release opens offline", offlineAgain === "second", String(offlineAgain));
  ok("no page errors", errors.length === 0, JSON.stringify(errors));
} finally {
  await browser?.close();
  server.kill();
  rmSync(out, { recursive: true, force: true });
  rmSync(certs, { recursive: true, force: true });
}
process.exit(fails ? 1 : 0);
