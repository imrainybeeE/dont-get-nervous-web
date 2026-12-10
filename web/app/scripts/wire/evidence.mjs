// Home's cards show their evidence line ("Not rehearsed yet", "61 of 64 words from memory last time") from the first
// frame they appear in, with no pop-in, and land in place without gliding. Seeds twelve speeches, then watches every
// frame from three loads.
// Usage: node app/scripts/wire/evidence.mjs [chromium|webkit]   (PORT=<port> reuses a running dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const { chromium, webkit } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
let failed = 0;
const ok = (name, pass, detail) => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${name}${pass || detail === undefined ? "" : "  " + JSON.stringify(detail)}`); };

async function run(base) {
  const browser = await engine.launch(launchOptions(engine));
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.goto(base + "#/home");
    await page.getByRole("button", { name: "English sample" }).waitFor({ timeout: 20000 });
    await page.evaluate(async () => {
      const { Backend } = await import("/src/backend/Backend.ts");
      const backend = await Backend.open();
      const body = "# Opening\n\nGood morning, judges. Today I want to tell you about memory.\n\nThank you.";
      try { for (let i = 0; i < 12; i++) await backend.documents.create({ title: `Speech ${i + 1}`, body, language: "en" }); }
      finally { backend.close(); }
    });
    for (let round = 1; round <= 3; round++) {
      await page.addInitScript(() => {
        const seen = window.evidenceFrames = { cards: 0, missing: [], firstCardAt: undefined, glides: 0 };
        const animate = Element.prototype.animate;
        Element.prototype.animate = function (...args) { if (this.matches?.("li")) seen.glides++; return animate.apply(this, args); };
        const sample = () => {
          for (const card of document.querySelectorAll(".home-document")) {
            seen.cards++;
            seen.firstCardAt ??= performance.now();
            const line = card.querySelector(".home-document-evidence")?.textContent?.trim();
            if (!line && seen.missing.length < 5) seen.missing.push({ at: Math.round(performance.now()), title: card.getAttribute("aria-label") });
          }
          if (performance.now() < 6000) requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
      });
      await page.reload();
      await page.waitForFunction(() => performance.now() > 4000, null, { timeout: 10000, polling: 200 });
      const frames = await page.evaluate(() => window.evidenceFrames);
      ok(`load ${round}: cards appeared`, frames.cards > 0, frames);
      ok(`load ${round}: every card shows its evidence line from its first frame`, frames.cards > 0 && frames.missing.length === 0, frames.missing);
      ok(`load ${round}: the cards land in place without gliding`, frames.glides === 0, frames.glides);
      const lines = await page.locator(".home-document-evidence").allTextContents();
      ok(`load ${round}: twelve cards, each saying it isn't rehearsed yet`, lines.length === 12 && lines.every(line => line === "Not rehearsed yet"), lines);
    }
    ok("no page errors", errors.length === 0, errors);
  } finally { await browser.close(); }
}

if (process.env.PORT) await run(`http://127.0.0.1:${process.env.PORT}/`);
else await withApp(run);
if (failed) { console.log(`${failed} failed`); process.exitCode = 1; }
