import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, webkit, request, type Page, type BrowserContext } from "playwright";
import { build, preview, type PreviewServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const configFile = fileURLToPath(new URL("../vite.config.ts", import.meta.url));
const headersFile = new URL("../public/_headers", import.meta.url);
const fixture = (name: string) => readFile(new URL("../../test/ScriptImport/fixtures/" + name, import.meta.url));
// Pin the reviewed policy independently of the file serving it. Merely
// comparing two copies derived from _headers would accept policy regressions.
const expectedPolicy = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval' https://accounts.google.com/gsi/client",
  "style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style",
  "connect-src 'self' https://accounts.google.com/gsi/ https://www.googleapis.com https://openidconnect.googleapis.com https://openrouter.ai https://api.anthropic.com https://generativelanguage.googleapis.com",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "media-src 'self' blob:",
  "worker-src 'self' blob:",
  "frame-src https://accounts.google.com/gsi/",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "upgrade-insecure-requests",
].join("; ");
const globalHeaders = {
  "content-security-policy": expectedPolicy,
  "cross-origin-opener-policy": "same-origin-allow-popups",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "microphone=(self), camera=(), geolocation=()",
  "strict-transport-security": "max-age=31536000",
};
const models = ["eng", "msa", "chi_sim"].map(lang => "/ocr/v7/" + lang + ".traineddata.gz");
const providerURLs = [
  "https://openrouter.ai/api/v1/chat/completions",
  "https://api.anthropic.com/v1/messages",
  "https://generativelanguage.googleapis.com/v1beta/interactions",
];
let scratch: string;
let chromiumTLS: string;
let genuine: PreviewServer;
let instrumented: PreviewServer;

async function serve(outDir: string) {
  return preview({ configFile, logLevel: "error", build: { outDir },
    preview: { host: "127.0.0.1", port: 0, strictPort: true,
      https: { key: await readFile(join(scratch, "key.pem")), cert: await readFile(join(scratch, "cert.pem")) } } });
}
function address(server: PreviewServer) {
  const bound = server.httpServer.address();
  if (!bound || typeof bound === "string") throw new Error("No preview port");
  return "https://127.0.0.1:" + bound.port;
}

beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), "dgn-csp-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes",
    "-keyout", join(scratch, "key.pem"), "-out", join(scratch, "cert.pem"),
    "-days", "1", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1"], { stdio: "ignore" });
  const cert = new X509Certificate(await readFile(join(scratch, "cert.pem")));
  chromiumTLS = "--ignore-certificate-errors-spki-list=" + createHash("sha256")
    .update(cert.publicKey.export({ type: "spki", format: "der" })).digest("base64");
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    const original = join(scratch, "original");
    const probe = join(scratch, "probe");
    await build({ configFile, logLevel: "error", build: { outDir: original } });
    await build({ configFile, logLevel: "error", build: { outDir: probe }, plugins: [{
      name: "csp-test-entry",
      // The production UI currently exposes preview screens, not import/AI
      // controls. Exercise the actual browser backend, bundled as normal code.
      transform(source, id) {
        if (!id.endsWith("/app/src/main.tsx")) return undefined;
        return source + `
import { ScriptImporter } from "../../src/ScriptImport/index.ts";
import { OpenRouterProvider, ClaudeProvider, GeminiProvider } from "../../src/CoachAgent/index.ts";
import { browserSpeechPlatform } from "../../src/SpeechIO/index.ts";
import { loadGoogleIdentityServices } from "../../src/GoogleSync/index.ts";
Object.assign(window, { cspProbe: {
  photo: async (bytes) => (await ScriptImporter.fromImages([new Uint8Array(bytes)])).body,
  pdf: async (bytes) => (await ScriptImporter.fromFile({name: "Recital.pdf", data: new Uint8Array(bytes)})).body,
  microphone: async () => {
    const stream = await browserSpeechPlatform().getUserMedia({audio: {echoCancellation: false, noiseSuppression: false, autoGainControl: false}});
    try { return stream.getAudioTracks().map(track => ({kind: track.kind, state: track.readyState})); }
    finally { stream.getTracks().forEach(track => track.stop()); }
  },
  google: async () => !!(await loadGoogleIdentityServices()),
  providers: async () => {
    const results = [];
    for (const factory of [OpenRouterProvider, ClaudeProvider, GeminiProvider]) {
      const provider = factory.make({apiKey: () => "synthetic-test-key"});
      try {
        for await (const event of provider.respond("Test", [], [], {execute: async () => ({content: "", isError: false})})) {
          results.push(event);
        }
      } catch (error) { results.push({provider: provider.id, error: error.reason?.kind}); }
    }
    return results;
  },
} });`;
      },
    }] });
    genuine = await serve(original);
    instrumented = await serve(probe);
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
}, 60_000);

afterAll(async () => {
  await instrumented?.close();
  await genuine?.close();
  if (scratch) await rm(scratch, { recursive: true, force: true });
});

interface Probe {
  photo(bytes: number[]): Promise<string>;
  pdf(bytes: number[]): Promise<string>;
  microphone(): Promise<{ kind: string; state: string }[]>;
  google(): Promise<boolean>;
  providers(): Promise<unknown[]>;
}
declare global { interface Window { cspProbe: Probe } }

async function watch(context: BrowserContext) {
  const consoleViolations: string[] = [];
  const reports: string[] = [];
  await context.exposeBinding("reportCSP", (_source, value: string) => { reports.push(value); });
  await context.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", event => {
      void (window as unknown as { reportCSP(value: string): Promise<void> }).reportCSP(
        event.effectiveDirective + ": " + event.blockedURI);
    });
  });
  context.on("console", message => {
    if (/content.security.policy|violat(?:es|ion).*directive|refused to .*because.*directive/iu.test(message.text())) {
      consoleViolations.push(message.text());
    }
  });
  return async () => {
    expect(reports).toEqual([]);
    expect(consoleViolations).toEqual([]);
  };
}
async function load(page: Page, url: string) {
  const response = await page.goto(url);
  expect(response?.ok()).toBe(true);
  expect(response?.headers()["content-security-policy"]).toBe(expectedPolicy);
  await page.waitForFunction(() => !!document.querySelector("#root")?.childElementCount);
}
async function controlled(page: Page) {
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
}

const commonHeaders = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, x-api-key, anthropic-version, anthropic-dangerous-direct-browser-access, x-goog-api-key",
};

for (const engine of [chromium, webkit]) {
  describe(engine.name() + " production CSP", () => {
    it("loads the unchanged production shell with security headers and retains them offline", async () => {
      const browser = await engine.launch(engine === chromium ? { args: [chromiumTLS] } : {});
      let noViolations: (() => Promise<void>) | undefined;
      try {
        const context = await browser.newContext({ ignoreHTTPSErrors: true });
        const page = await context.newPage();
        noViolations = await watch(context);
        const origin = address(genuine);
        await load(page, origin);
        await controlled(page);
        for (const path of ["/", "/index.html", "/sw.js"]) {
          const response = await context.request.get(origin + path);
          expect(response.headers()).toMatchObject({
            ...globalHeaders,
            "cache-control": "no-cache",
          });
        }
        await context.setOffline(true);
        await load(page, origin);
        await controlled(page);
      } finally {
        try { await noViolations?.(); } finally { await browser.close(); }
      }
    }, 60_000);

    for (const offline of [false, true]) {
      it("imports a real photo and PDF " + (offline ? "on first use offline" : "online"), async () => {
        // Both scenarios start with an empty browser cache; the offline
        // scenario must not reuse model data from the online OCR test.
        const browser = await engine.launch(engine === chromium ? { args: [chromiumTLS] } : {});
        let noViolations: (() => Promise<void>) | undefined;
        const served: string[] = [];
        const countRequest = (request: { url?: string | undefined }) => { served.push(request.url ?? ""); };
        instrumented.httpServer.on("request", countRequest);
        try {
          const context = await browser.newContext({ ignoreHTTPSErrors: true });
          const page = await context.newPage();
          noViolations = await watch(context);
          const origin = address(instrumented);
          const external: string[] = [];
          context.on("request", request => {
            if (request.url().startsWith("http") && new URL(request.url()).origin !== origin) external.push(request.url());
          });
          await load(page, origin);
          await controlled(page);
          // The service worker's own update check for /sw.js can land late on a busy machine; count from a quiet server.
          for (let seen = -1, quietSince = Date.now(), started = Date.now(); Date.now() - quietSince < 500 && Date.now() - started < 5000;) {
            if (served.length !== seen) { seen = served.length; quietSince = Date.now(); }
            await new Promise(resolve => setTimeout(resolve, 50));
          }
          const beforeOffline = served.length;
          if (offline) {
            await context.setOffline(true);
            await page.waitForFunction(() => !navigator.onLine);
            await load(page, origin);
            await controlled(page);
          }
          const photo = await page.evaluate(bytes => window.cspProbe.photo(bytes), Array.from(await fixture("english.png")));
          expect(photo).toContain("Good morning");
          expect(photo).toContain("school library");
          const pdf = await page.evaluate(bytes => window.cspProbe.pdf(bytes), Array.from(await fixture("Recital.pdf")));
          expect(pdf).toBe("Good morning, everyone.\nToday I will tell you about our garden.\n\nIt started last year.\n\nThank you.");
          expect(external).toEqual([]);
          // Playwright's offline mode doesn't stop the browser's own service-worker update check for /sw.js on the
          // offline reload (really offline, that check just fails). Nothing the import does may reach the server.
          if (offline) expect(served.slice(beforeOffline).filter(url => url !== "/sw.js")).toEqual([]);
        } finally {
          instrumented.httpServer.off("request", countRequest);
          try { await noViolations?.(); } finally { await browser.close(); }
        }
      }, 60_000);
    }

    it("allows the fake microphone, Google script and each real provider request", async () => {
      const browser = await engine.launch(engine === chromium ? { args: [chromiumTLS, "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] } : {});
      let noViolations: (() => Promise<void>) | undefined;
      try {
        // Keep service workers out of the request interception test; the
        // previous cases independently exercise the real cached shell.
        const context = await browser.newContext({ ignoreHTTPSErrors: true, serviceWorkers: "block" });
        await context.grantPermissions(["microphone"]);
        const requests: string[] = [];
        await context.route("https://accounts.google.com/gsi/client", async route => {
          requests.push(route.request().url());
          await route.fulfill({ contentType: "application/javascript", body: "window.google={accounts:{oauth2:{}}};" });
        });
        for (const url of providerURLs) await context.route(url, async route => {
          if (route.request().method() === "OPTIONS") {
            await route.fulfill({ status: 204, headers: commonHeaders });
            return;
          }
          expect(route.request().method()).toBe("POST");
          requests.push(route.request().url());
          // A provider-specific HTTP authentication error establishes that
          // the actual production client reached the origin past CSP/CORS.
          await route.fulfill({ status: 401, headers: commonHeaders,
            contentType: "application/json", body: '{"error":{"message":"Synthetic invalid key"}}' });
        });
        const page = await context.newPage();
        noViolations = await watch(context);
        await load(page, address(instrumented));
        // Playwright's WebKit uses mock capture devices; Chromium is launched
        // with a fake source above. Start through a real click.
        await page.evaluate(() => {
          const button = document.createElement("button");
          button.textContent = "Microphone probe";
          button.style.position = "fixed";
          button.style.zIndex = "10000";
          button.style.top = "0";
          button.style.left = "0";
          document.body.append(button);
          button.addEventListener("click", () => {
            Object.assign(window, { microphoneResult: window.cspProbe.microphone() });
          });
        });
        await page.getByRole("button", { name: "Microphone probe" }).click();
        expect(await page.evaluate(() => (window as unknown as { microphoneResult: Promise<unknown> }).microphoneResult)).toEqual([{ kind: "audio", state: "live" }]);
        expect(await page.evaluate(() => window.cspProbe.google())).toBe(true);
        expect(await page.evaluate(() => window.cspProbe.providers())).toEqual([
          { provider: "openRouter", error: "invalidKey" },
          { provider: "claude", error: "invalidKey" },
          { provider: "gemini", error: "invalidKey" },
        ]);
        expect(requests).toEqual(["https://accounts.google.com/gsi/client", ...providerURLs]);
      } finally {
        try { await noViolations?.(); } finally { await browser.close(); }
      }
    }, 60_000);
  });
}

// The deployed rules do not overlap on Cache-Control: Cloudflare joins
// repeated values, so relying on "last wins" would be incorrect.
it("ships the reviewed headers with unambiguous cache rules and preserves build bytes in preview", async () => {
  const source = await readFile(headersFile, "utf8");
  const rules = source.trim().split(/\r?\n\r?\n/u).map(block => {
    const [path, ...lines] = block.split(/\r?\n/u);
    const headers = lines.map(line => {
      const separator = line.indexOf(":");
      return [line.slice(0, separator).trim().toLowerCase(), line.slice(separator + 1).trim()] as const;
    });
    expect(new Set(headers.map(([name]) => name)).size).toBe(headers.length);
    return { path, headers };
  });
  expect(rules[0]).toEqual({ path: "/*", headers: Object.entries(globalHeaders) });
  expect(rules).toHaveLength(8);
  expect(source.split(/\r?\n/u).every(line => line.length <= 2000)).toBe(true);
  const match = (path: string) => {
    const entries = rules.filter(rule => rule.path === "/*" || rule.path === path ||
      rule.path === "/assets/*" && path.startsWith("/assets/")).flatMap(rule => rule.headers);
    expect(new Set(entries.map(([name]) => name)).size).toBe(entries.length);
    return Object.fromEntries(entries);
  };

  const api = await request.newContext({ ignoreHTTPSErrors: true, maxRedirects: 0 });
  try {
    for (const [server, directory] of [[genuine, "original"], [instrumented, "probe"]] as const) {
      const outDir = join(scratch, directory);
      expect(await readFile(join(outDir, "_headers"), "utf8")).toBe(source);
      const sw = await readFile(join(outDir, "sw.js"), "utf8");
      const prefix = "const __DGN_BUILD__ = ";
      expect(sw.startsWith(prefix)).toBe(true);
      const manifest = JSON.parse(sw.slice(prefix.length, sw.indexOf(";\n"))) as { files: string[]; digests: Record<string, string> };
      expect(manifest.files).toEqual(expect.arrayContaining(["/index.html", ...models]));
      expect(manifest.files).not.toContain("/_headers");
      const paths = ["/", "/sw.js", ...manifest.files];
      for (const path of paths) {
        const deployed = match(path);
        expect(deployed).toMatchObject(globalHeaders);
        if (path === "/" || path === "/index.html" || path === "/sw.js") {
          expect(deployed["cache-control"]).toBe("no-cache");
        } else if (path.startsWith("/assets/")) {
          expect(path).toMatch(/-[\w-]{8,}\.[^/]+$/u);
          expect(deployed["cache-control"]).toBe("public, max-age=31536000, immutable");
        } else if (models.includes(path)) {
          expect(deployed["content-type"]).toBe("application/octet-stream");
          expect(deployed["cache-control"]).toBe("no-cache, no-transform");
          expect(deployed["content-encoding"]).toBeUndefined();
        } else {
          expect(deployed["cache-control"]).toBeUndefined();
        }

        const response = await api.get(address(server) + path);
        expect(response.status(), path).toBe(200);
        expect(response.headers(), path).toMatchObject({ ...globalHeaders, "cache-control": "no-cache" });
        const file = path === "/" ? "/index.html" : path;
        const disk = await readFile(join(outDir, file));
        const actual = await response.body();
        expect(createHash("sha256").update(actual).digest("hex"), path).toBe(createHash("sha256").update(disk).digest("hex"));
        if (manifest.digests[file] !== undefined) {
          expect(createHash("sha256").update(actual).digest("hex"), path).toBe(manifest.digests[file]);
        }
        if (models.includes(path)) {
          expect(actual.subarray(0, 2).toString("hex"), path).toBe("1f8b");
          expect(response.headers()["content-encoding"], path).toBe("identity");
        }
        await response.dispose();
      }
    }
  } finally { await api.dispose(); }
});
