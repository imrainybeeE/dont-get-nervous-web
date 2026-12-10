// Settings' sliders are the app's own control in every engine (no browser look), as wide as the segmented controls
// beside them, and their fill follows the value from the pointer and the keys.
// Usage: node app/scripts/wire/slider.mjs [chromium|webkit]   (PORT=<port> reuses a running dev server)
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
    await page.goto(base + "#/settings/rehearsal");
    await page.waitForSelector(".settings-content .dgn-slider", { timeout: 15000 });
    await page.waitForTimeout(500);
    const state = await page.evaluate(() => {
      const width = selector => [...document.querySelectorAll(selector)].map(e => Math.round(e.getBoundingClientRect().width));
      const input = document.querySelector(".settings-content .dgn-slider input");
      return { sliders: width(".settings-content .dgn-slider"), segmented: width(".settings-content .dgn-segmented"),
        appearance: getComputedStyle(input).appearance || getComputedStyle(input).webkitAppearance, track: !!document.querySelector(".dgn-slider-track .dgn-slider-fill") };
    });
    ok("sliders are drawn by the app, not the browser", state.appearance === "none" && state.track, state);
    ok("sliders are as wide as the segmented controls", state.sliders.length > 0 && state.sliders.every(w => w === state.segmented[0]), state);
    const slider = page.locator(".settings-content .dgn-slider").first();
    const fill = () => slider.evaluate(e => e.querySelector(".dgn-slider-fill").getBoundingClientRect().width / e.querySelector(".dgn-slider-track").getBoundingClientRect().width);
    const box = await slider.locator("input").boundingBox();
    await page.mouse.click(box.x + box.width - 2, box.y + box.height / 2);
    await page.waitForTimeout(200);
    ok("a click at the end fills the track", Math.abs(await fill() - 1) < .01, await fill());
    await slider.locator("input").press("Home");
    await page.waitForTimeout(200);
    ok("Home empties it", (await fill()) < .01, await fill());
    ok("no page errors", errors.length === 0, errors);
  } finally {
    await browser.close();
  }
}

if (process.env.PORT) await run(`http://127.0.0.1:${process.env.PORT}/`);
else await withApp(run);
process.exit(failed ? 1 : 0);
