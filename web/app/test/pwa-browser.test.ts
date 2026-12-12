import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, webkit, type Page } from "playwright";
import { build } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const configFile = fileURLToPath(new URL("../vite.config.ts", import.meta.url));
let scratch: string;
let first: string;
let second: string;

beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), "dgn-pwa-"));
  first = join(scratch, "first");
  second = join(scratch, "second");
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    for (const [outDir, version] of [[first, "first"], [second, "second"]] as const) {
      await build({
        configFile, logLevel: "error",
        build: { outDir },
        plugins: [{
          name: "pwa-test-release",
          transformIndexHtml: html => html.replace("</head>", `<meta name="test-release" content="${version}"></head>`),
          transform(source, id) {
            if (id.endsWith("/app/src/main.tsx")) return source + `
import { ScriptImporter as testImporter } from "../../src/ScriptImport/index.ts";
Object.assign(window, { dgnTestImport: async (bytes) =>
  (await testImporter.fromImages([new Uint8Array(bytes)])).body });
document.documentElement.dataset.testRelease = "${version}";
`;
            return undefined;
          },
        }],
      });
    }
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
}, 60_000);

afterAll(async () => { if (scratch) await rm(scratch, { recursive: true, force: true }); });

const mime: Record<string, string> = {
  html: "text/html", js: "text/javascript", css: "text/css",
  woff2: "font/woff2", png: "image/png", svg: "image/svg+xml",
  webmanifest: "application/manifest+json", wasm: "application/wasm",
};

async function fixture() {
  let release = first;
  let broken = false;
  let network = true;
  let delayOCR = false;
  let pendingOCR = 0;
  let peakOCR = 0;
  let interruptPath: string | undefined;
  let canonicalRoot = false;
  const replacements = new Map<string, string>();
  const requests: string[] = [];
  const server = createServer(async (req, res) => {
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    requests.push(path);
    if (!network) { req.socket.destroy(); return; }
    if (canonicalRoot && path === "/index.html") { res.writeHead(308, { Location: "/" }); res.end(); return; }
    const name = path === "/" ? "/index.html" : path;
    try {
      const bytes = replacements.get(path) ?? await readFile(join(broken && path === "/index.html" ? (release === first ? second : first) : release, name));
      if (delayOCR && path.startsWith("/ocr/")) {
        peakOCR = Math.max(peakOCR, ++pendingOCR);
        let finished = false;
        const finish = () => { if (!finished) { finished = true; pendingOCR--; } };
        res.once("finish", finish);
        res.once("close", finish);
        await new Promise<void>(resolve => setTimeout(resolve, 25));
      }
      if (path === interruptPath && typeof bytes !== "string") {
        interruptPath = undefined;
        res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": bytes.length, "Cache-Control": "no-cache" });
        res.write(bytes.subarray(0, 32_768));
        // Truncate a response after its headers and part of the body arrive.
        await new Promise<void>(resolve => setTimeout(resolve, 25));
        res.destroy();
        return;
      }
      res.writeHead(200, { "Content-Type": mime[name.split(".").at(-1) ?? ""] ?? "application/octet-stream", "Cache-Control": "no-cache" });
      res.end(bytes);
    } catch { res.writeHead(404); res.end(); }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test port");
  return {
    url: `http://127.0.0.1:${address.port}/`, requests,
    release: () => { release = second; },
    broken: (value: boolean) => { broken = value; },
    online: (value: boolean) => { network = value; },
    replace: (path: string, body: string) => { replacements.set(path, body); },
    delayOCR: () => { delayOCR = true; },
    peakOCR: () => peakOCR,
    interruptOnce: (path: string) => { interruptPath = path; },
    canonicalRoot: () => { canonicalRoot = true; },
    close: () => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}

async function loaded(page: Page, version: string) {
  await page.waitForFunction(v => document.documentElement.dataset.testRelease === v && !!document.querySelector("#root")?.childElementCount, version);
  expect(await page.locator('meta[name="test-release"]').getAttribute("content")).toBe(version);
}

async function controlled(page: Page) {
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
}

async function cacheNames(page: Page) {
  return page.evaluate(() => caches.keys());
}

async function metadata(page: Page) {
  return page.evaluate(async () => {
    const manifest = await (await fetch("/manifest.webmanifest")).json() as {
      display: string; start_url: string; scope: string; icons: { src: string; type: string }[];
    };
    const dimensions = await Promise.all([...manifest.icons.map(icon => icon.src), "/apple-touch-icon.png"].map(async src => {
      const image = new Image();
      image.src = src;
      await image.decode();
      return [image.naturalWidth, image.naturalHeight];
    }));
    return { display: manifest.display, start: manifest.start_url, scope: manifest.scope, dimensions,
      touch: document.querySelector('link[rel="apple-touch-icon"]')?.getAttribute("href"),
      capable: document.querySelector('meta[name="apple-mobile-web-app-capable"]')?.getAttribute("content"),
      title: document.querySelector('meta[name="apple-mobile-web-app-title"]')?.getAttribute("content"),
      viewport: document.querySelector('meta[name="viewport"]')?.getAttribute("content") };
  });
}

describe("production build", () => {
  it("opens the entry script with V8's compile hint", async () => {
    const html = await readFile(join(first, "index.html"), "utf8");
    const entry = /<script type="module"[^>]* src="\/([^"]+)"/.exec(html)?.[1];
    expect(entry).toMatch(/^assets\/index-.*\.js$/);
    expect(await readFile(join(first, entry!), "utf8")).toMatch(/^\/\/# allFunctionsCalledOnLoad\n/);
  });
});

for (const engine of [chromium, webkit]) {
  describe(engine.name() + " production shell", () => {
    it("completes one precache response at a time and retries a truncated body", async () => {
      const host = await fixture();
      const browser = await engine.launch();
      try {
        const model = "/ocr/v7/eng.traineddata.gz";
        host.delayOCR();
        host.interruptOnce(model);
        const page = await browser.newPage();
        await page.goto(host.url);
        await loaded(page, "first");
        await controlled(page);
        expect(host.peakOCR()).toBe(1);
        expect(host.requests.filter(path => path === model)).toHaveLength(2);
        // The retried model is the exact original compressed file, not the
        // partial response, and is available before the first offline use.
        const expected = await readFile(join(first, model));
        host.online(false);
        await page.context().setOffline(true);
        const actual = await page.evaluate(async path => {
          const response = await fetch(path);
          const digest = await crypto.subtle.digest("SHA-256", await response.arrayBuffer());
          return { status: response.status, digest: Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("") };
        }, model);
        expect(actual.status).toBe(200);
        expect(actual.digest).toBe(createHash("sha256").update(expected).digest("hex"));
      } finally {
        await browser.close();
        await host.close();
      }
    }, 60_000);

    it("installs and opens offline on hosts that redirect /index.html to /", async () => {
      const host = await fixture();
      const browser = await engine.launch();
      try {
        host.canonicalRoot();
        const page = await browser.newPage();
        await page.goto(host.url);
        await loaded(page, "first");
        await controlled(page);
        host.online(false);
        await page.context().setOffline(true);
        await page.reload();
        await loaded(page, "first");
      } finally {
        await browser.close();
        await host.close();
      }
    }, 60_000);

    it("discards a partial installation without retrying a wrong asset digest", async () => {
      const host = await fixture();
      const browser = await engine.launch();
      try {
        const model = "/ocr/v7/msa.traineddata.gz";
        host.replace(model, "wrong model bytes");
        const page = await browser.newPage();
        await page.goto(host.url);
        await loaded(page, "first");
        await expect.poll(() => host.requests.includes(model)).toBe(true);
        await page.waitForFunction(async () => {
          const registration = await navigator.serviceWorker.getRegistration();
          return !registration?.installing && !registration?.waiting && !registration?.active;
        });
        expect(host.requests.filter(path => path === model)).toHaveLength(1);
        expect(await cacheNames(page)).toEqual([]);
        expect(await page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(false);
      } finally {
        await browser.close();
        await host.close();
      }
    }, 30_000);

    it("reads a photo on the first OCR use offline, including all three language models", async () => {
      const host = await fixture();
      const browser = await engine.launch();
      try {
        const context = await browser.newContext();
        const page = await context.newPage();
        const remote: string[] = [];
        context.on("request", request => {
          if (request.url().startsWith("http") && new URL(request.url()).origin !== new URL(host.url).origin) {
            remote.push(request.url());
          }
        });
        await page.goto(host.url);
        await loaded(page, "first");
        await controlled(page);
        const cached = await page.evaluate(async () => {
          const names = await caches.keys();
          const cache = await caches.open(names[0] ?? "");
          return (await cache.keys()).map(request => new URL(request.url).pathname);
        });
        expect(cached).toEqual(expect.arrayContaining([
          "/ocr/v7/worker.min.js",
          ...["eng", "msa", "chi_sim"].map(lang => "/ocr/v7/" + lang + ".traineddata.gz"),
          ...["lstm", "simd-lstm", "relaxedsimd-lstm"].flatMap(core =>
            [".js", ".wasm"].map(ext => "/ocr/v7/tesseract-core-" + core + ext)),
        ]));
        host.online(false);
        await context.setOffline(true);
        await page.reload();
        await loaded(page, "first");
        const bytes = Array.from(await readFile(new URL("../../test/ScriptImport/fixtures/english.png", import.meta.url)));
        const text = await page.evaluate(async bytes => {
          const importer = (window as unknown as { dgnTestImport: (bytes: number[]) => Promise<string> }).dgnTestImport;
          return importer(bytes);
        }, bytes);
        expect(text).toContain("Good morning");
        expect(text).toContain("school library");
        expect(remote).toEqual([]);
      } finally {
        await browser.close();
        await host.close();
      }
    }, 60_000);

    it("revalidates cached code after every replacement and fails closed without genuine bytes", async () => {
      const host = await fixture();
      const browser = await engine.launch();
      try {
        const context = await browser.newContext();
        const page = await context.newPage();
        await page.goto(host.url);
        await loaded(page, "first");
        await controlled(page);
        const script = await page.locator('script[type="module"][src]').getAttribute("src");
        if (!script) throw new Error("Missing app entry");
        const path = new URL(script, host.url).pathname;
        const genuine = await readFile(join(first, path), "utf8");
        const marker = 'document.documentElement.dataset.tampered = "yes";';
        const poison = async (url: string, body: string, type: string) => {
          await page.evaluate(async ({ url, body, type }) => {
            const cache = await caches.open((await caches.keys())[0] ?? "");
            await cache.put(url, new Response(body, { headers: { "Content-Type": type } }));
          }, { url, body, type });
        };
        const request = (url: string) => page.evaluate(async url => {
          const response = await fetch(url, { cache: "reload" });
          return { status: response.status, body: await response.text() };
        }, url);
        // Warm the valid entry, then replace it without restarting the worker.
        expect(await request(path)).toEqual({ status: 200, body: genuine });
        await poison(path, genuine + "\n" + marker, "text/javascript");
        const attempts = host.requests.filter(url => url === path).length;
        expect(await request(path)).toEqual({ status: 200, body: genuine });
        expect(host.requests.filter(url => url === path).length).toBeGreaterThan(attempts);
        await page.reload();
        await loaded(page, "first");
        expect(await page.locator("html").getAttribute("data-tampered")).toBeNull();

        // Even a successful network response cannot override the active digest.
        await poison(path, marker, "text/javascript");
        host.replace(path, marker);
        expect(await request(path)).toMatchObject({ status: 503, body: expect.stringContaining("integrity check failed") });
        await page.reload();
        expect(await page.locator("html").getAttribute("data-tampered")).toBeNull();
        expect(await page.locator("html").getAttribute("data-test-release")).toBeNull();

        host.online(false);
        await context.setOffline(true);
        expect(await request(path)).toMatchObject({ status: 503 });
        // All other executable entries, including lazy OCR code, fail closed too.
        for (const [url, type] of [
          ["/ocr/v7/worker.min.js", "text/javascript"],
          ["/ocr/v7/tesseract-core-lstm.wasm", "application/wasm"],
          ["/ocr/v7/eng.traineddata.gz", "application/octet-stream"],
        ] as const) {
          await poison(url, marker, type);
          expect(await request(url)).toMatchObject({ status: 503 });
        }
        await poison("/index.html", "<script>" + marker + "</script>", "text/html");
        const navigation = await page.goto(new URL("index.html", host.url).href);
        expect(navigation?.status()).toBe(503);
        expect(await page.locator("body").innerText()).toContain("integrity check failed");
        expect(await page.locator("html").getAttribute("data-tampered")).toBeNull();
      } finally {
        await browser.close();
        await host.close();
      }
    }, 60_000);

    it("measures the SHA-256 cost for representative cached assets", async () => {
      const host = await fixture();
      const browser = await engine.launch();
      try {
        const page = await browser.newPage();
        await page.goto(host.url);
        await loaded(page, "first");
        await controlled(page);
        host.online(false);
        await page.context().setOffline(true);
        const measurements = await page.evaluate(async () => {
          const cache = await caches.open((await caches.keys())[0] ?? "");
          const script = document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.src;
          if (!script) throw new Error("Missing app entry");
          const urls = ["/index.html", script, "/ocr/v7/worker.min.js",
            "/ocr/v7/tesseract-core-lstm.wasm", "/ocr/v7/chi_sim.traineddata.gz"];
          const median = (samples: number[]) => samples.sort((a, b) => a - b)[Math.floor(samples.length / 2)];
          const results = [];
          for (const url of urls) {
            const direct: number[] = [], verification: number[] = [], served: number[] = [];
            let bytes = 0;
            for (let i = 0; i < 7; i++) {
              let start = performance.now();
              const cached = await cache.match(url);
              if (!cached) throw new Error("Missing cached asset");
              bytes = (await cached.arrayBuffer()).byteLength;
              direct.push(performance.now() - start);
              const candidate = await cache.match(url);
              if (!candidate) throw new Error("Missing cached asset");
              start = performance.now();
              await crypto.subtle.digest("SHA-256", await candidate.clone().arrayBuffer());
              verification.push(performance.now() - start);
              await candidate.body?.cancel();
              start = performance.now();
              const response = await fetch(url, { cache: "reload" });
              if (!response.ok || (await response.arrayBuffer()).byteLength !== bytes) throw new Error("Offline asset unavailable");
              served.push(performance.now() - start);
            }
            results.push({ path: new URL(url, location.href).pathname, bytes,
              cacheReadMs: median(direct), verifyMs: median(verification), verifiedFetchMs: median(served) });
          }
          return results;
        });
        console.log(engine.name() + " cache integrity timings (median of 7):", JSON.stringify(measurements));
        expect(measurements).toHaveLength(5);
      } finally {
        await browser.close();
        await host.close();
      }
    }, 60_000);

    it("loads, reloads offline, and switches releases coherently after reconnecting", async () => {
      const host = await fixture();
      const browser = await engine.launch();
      try {
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        const page = await context.newPage();
        await page.goto(host.url);
        await loaded(page, "first");
        const dialogs: string[] = [];
        page.on("dialog", dialog => { dialogs.push(dialog.message()); void dialog.accept(); });
        await controlled(page);
        const initial = await cacheNames(page);
        expect(initial).toHaveLength(1);
        const onlineMetadata = await metadata(page);
        expect(onlineMetadata).toMatchObject({ display: "standalone", start: "/", scope: "/", touch: "/apple-touch-icon.png", capable: "yes", title: "dgn!" });
        expect(onlineMetadata.dimensions.slice(0, 2)).toEqual([[192, 192], [512, 512]]);
        expect(onlineMetadata.dimensions[2]?.every(value => value > 0)).toBe(true);
        expect(onlineMetadata.dimensions[3]).toEqual([180, 180]);
        expect(onlineMetadata.viewport).toContain("viewport-fit=cover");
        host.online(false);
        await context.setOffline(true);
        host.release();
        await page.reload();
        await loaded(page, "first");
        expect(await metadata(page)).toEqual(onlineMetadata);
        expect(await cacheNames(page)).toEqual(initial);
        // A new deployment briefly returning an older index must not replace A.
        host.broken(true);
        const attempts = host.requests.filter(path => path === "/index.html").length;
        const ocrAttempts = host.requests.filter(path => path.startsWith("/ocr/")).length;
        host.online(true);
        await context.setOffline(false);
        await expect.poll(() => host.requests.filter(path => path === "/index.html").length, { timeout: 10_000 }).toBeGreaterThan(attempts);
        await expect.poll(() => page.evaluate(async () => {
          const registration = await navigator.serviceWorker.getRegistration();
          return !registration?.installing && !registration?.waiting;
        })).toBe(true);
        expect(await cacheNames(page)).toEqual(initial);
        expect(host.requests.filter(path => path.startsWith("/ocr/"))).toHaveLength(ocrAttempts);
        await loaded(page, "first");
        host.broken(false);
        await context.setOffline(true);
        await context.setOffline(false);
        // A reconnect must discover updates without another navigation.
        await page.waitForFunction(async () => !!(await navigator.serviceWorker.getRegistration())?.waiting, undefined, { timeout: 15_000 });
        await loaded(page, "first");
        // A second open window must not be silently switched to the new worker.
        const other = await context.newPage();
        await other.goto(host.url);
        await loaded(other, "first");
        await controlled(other);
        // The app's own notice (boot/UpdateNotice.tsx) offers the update and explains a refusal in place.
        const notice = page.locator(".update-notice");
        await notice.getByRole("button", { name: "Update" }).click();
        await expect.poll(() => notice.textContent()).toContain("Close the app's other windows");
        await loaded(page, "first");
        await loaded(other, "first");
        await other.close();
        // The fully installed waiting release can activate even if Wi-Fi drops again.
        host.online(false);
        await context.setOffline(true);
        await notice.getByRole("button", { name: "Update" }).click();
        await loaded(page, "second");
        await controlled(page);
        host.online(false);
        await context.setOffline(true);
        await page.reload();
        await loaded(page, "second");
        expect(await cacheNames(page)).not.toContain(initial[0]);
        expect(await cacheNames(page)).toHaveLength(1);
        expect(await metadata(page)).toEqual(onlineMetadata);
        expect(dialogs).toEqual([]);
      } finally {
        await browser.close();
        await host.close();
      }
    }, 60_000);

    it("rejects a successful response from the wrong deployment during precache", async () => {
      const host = await fixture();
      const browser = await engine.launch();
      try {
        host.broken(true);
        const page = await browser.newPage();
        await page.goto(host.url);
        await loaded(page, "first");
        await page.waitForFunction(async () => {
          const registration = await navigator.serviceWorker.getRegistration();
          return !!registration?.active || (!registration && document.documentElement.dataset.testRelease === "first");
        });
        // Observe the actual precache attempt before evaluating its outcome.
        await expect.poll(() => host.requests.includes("/index.html")).toBe(true);
        await page.waitForFunction(async () => {
          const registration = await navigator.serviceWorker.getRegistration();
          return !registration?.installing && !registration?.waiting && !registration?.active;
        });
        await expect.poll(() => cacheNames(page)).toEqual([]);
        expect(host.requests.some(path => path.startsWith("/ocr/"))).toBe(false);
        expect(await page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(false);
        // No navigation is needed to recover from an initial failed installation.
        host.broken(false);
        const context = page.context();
        await context.setOffline(true);
        await context.setOffline(false);
        await controlled(page);
        host.online(false);
        await context.setOffline(true);
        await page.reload();
        await loaded(page, "first");
      } finally {
        await browser.close();
        await host.close();
      }
    }, 30_000);

    it("reopens the cached shell at iPad and phone touch sizes", async () => {
      const host = await fixture();
      const browser = await engine.launch();
      try {
        for (const viewport of [{ width: 820, height: 1180 }, { width: 390, height: 844 }]) {
          host.online(true);
          const context = await browser.newContext({ viewport, hasTouch: true, deviceScaleFactor: 2 });
          try {
            const page = await context.newPage();
            await page.goto(host.url);
            await loaded(page, "first");
            await controlled(page);
            host.online(false);
            await context.setOffline(true);
            await page.goto(new URL("index.html#/settings", host.url).href);
            await loaded(page, "first");
            expect(await metadata(page)).toMatchObject({ capable: "yes", display: "standalone" });
          } finally {
            await context.close();
          }
        }
      } finally {
        await browser.close();
        await host.close();
      }
    }, 60_000);
  });
}
