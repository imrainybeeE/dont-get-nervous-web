import { createServer } from "vite";
import { fileURLToPath } from "node:url";

export const appRoot = fileURLToPath(new URL("../", import.meta.url));
export const screensRoot = fileURLToPath(new URL("../../../docs/screens/", import.meta.url));

export async function withApp(run) {
  const server = await createServer({
    configFile: fileURLToPath(new URL("../vite.config.ts", import.meta.url)),
    // No hot reload: a file saved during a run must not reload the page under a check.
    server: { host: "127.0.0.1", port: 0, strictPort: false, open: false, hmr: false },
    // Keep the review server's dependency cache separate from other dev servers.
    cacheDir: fileURLToPath(new URL("../node_modules/.vite-review", import.meta.url)),
  });
  try {
    await server.listen();
    const address = server.httpServer?.address();
    if (!address || typeof address === "string") throw new Error("Vite did not provide a TCP port");
    await run(`http://127.0.0.1:${address.port}/`);
  } finally {
    await server.close();
  }
}

export function appearanceURL(base, route, options) {
  const url = new URL(base);
  // Explicit defaults prevent a previous visit's localStorage from changing a capture.
  url.search = new URLSearchParams({
    style: "plastic", scheme: "light", accent: "cobalt", textSize: "3",
    edges: "torn", ruling: "plain", sheets: "under", outlineSide: "left",
    calmMotion: "false", ...options,
  }).toString();
  url.hash = "/" + route;
  return url.href;
}

export async function openScreen(page, base, route, options) {
  const response = await page.goto(appearanceURL(base, route, options), { waitUntil: "load" });
  // WebKit may revalidate a cached document with 304; hash-only navigation has no response.
  if (response && !response.ok() && response.status() !== 304) {
    throw new Error(`Failed to load ${route}: ${response.status()}`);
  }
  await page.locator("#root > *").first().waitFor({ state: "attached" });
  await page.waitForFunction(({ style, accent, scheme }) => {
    const data = document.documentElement.dataset;
    const expectedScheme = style === "paper" ? "light" : scheme === "system"
      ? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : scheme;
    return data.style === style && data.accent === accent && data.scheme === expectedScheme;
  }, { style: options.style ?? "plastic", accent: options.accent ?? "cobalt", scheme: options.scheme ?? "light" });
}

export async function settle(page) {
  await page.evaluate(async () => {
    // Force layout before waiting for fonts used by the rendered screen.
    document.body.getBoundingClientRect();
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    await frame();
    await frame();
    await document.fonts.ready;
    // Infinite decorative animations should never block capture.
    const finite = document.getAnimations().filter(animation =>
      animation.playState === "running" && Number.isFinite(animation.effect?.getComputedTiming().endTime));
    let timeout;
    try {
      await Promise.race([
        Promise.allSettled(finite.map(animation => animation.finished)),
        new Promise(resolve => { timeout = setTimeout(resolve, 1500); }),
      ]);
    } finally {
      clearTimeout(timeout);
    }
    await frame();
    await frame();
  });
}

/** Saves `key` as the device's own AI key in Settings → AI; whether it was saved. */
export async function saveKey(page, base, key) {
  await page.goto(`${base.replace(/\/$/, "")}/?demo#/settings/ai`);
  await page.getByText("Your own key", { exact: true }).click({ timeout: 15000 });
  await page.getByLabel("Your key").fill(key);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  return page.waitForSelector(".settings-key-saved", { timeout: 8000 }).then(() => true, () => false);
}
