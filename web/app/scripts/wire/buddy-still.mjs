// With reduced motion or Calm, a buddy reaction keeps the glossy jelly and only changes its eyes, then returns to rest;
// the drawn CSS face is only for a browser without WebGL.
// Usage: node app/scripts/wire/buddy-still.mjs [chromium|webkit]   (PORT=<port> reuses a running dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const { chromium, webkit } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
let failed = 0;
const ok = (name, pass, detail) => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${name}${pass || detail === undefined ? "" : "  " + JSON.stringify(detail)}`); };

const look = page => page.evaluate(() => {
  const host = document.querySelector(".home-welcome .liquid");
  const stage = host?.querySelector(".liquid__stage"), face = host?.querySelector(".liquid__fallback");
  return host && { mode: host.dataset.mode, reaction: host.dataset.reaction ?? null,
    stage: getComputedStyle(stage).visibility === "visible" && getComputedStyle(stage).display !== "none",
    face: getComputedStyle(face).display !== "none" };
});

async function check(page, label) {
  await page.getByRole("button", { name: "Ask your coach" }).waitFor({ timeout: 15000 });
  await page.waitForFunction(() => { const host = document.querySelector(".home-welcome .liquid"); return host?.dataset.mode && !host.dataset.reaction; }, null, { timeout: 10000 });
  await page.waitForTimeout(300);
  const box = await page.locator(".home-welcome .liquid").boundingBox();
  const clip = { x: box.x, y: box.y, width: box.width, height: box.height };
  const rest = await page.screenshot({ clip });
  const before = await look(page);
  ok(`${label}: the buddy rests as the still jelly`, before?.mode === "still" && before.stage && !before.face, before);
  // A tap greets and opens the coach; closing it straight away shows the buddy while its 2.5 s reaction still plays.
  await page.getByRole("button", { name: "Ask your coach" }).click();
  await page.keyboard.press("Escape");
  await page.waitForTimeout(900);
  const during = await look(page);
  const happy = await page.screenshot({ clip });
  ok(`${label}: reacting keeps the jelly, with no drawn face`, during?.reaction === "happy" && during.stage && !during.face, during);
  ok(`${label}: the reaction changes the jelly's eyes`, !happy.equals(rest));
  await page.waitForTimeout(2400);
  const after = await look(page);
  ok(`${label}: it returns to its resting pose`, after?.reaction === null && after.stage && !after.face && !(await page.screenshot({ clip })).equals(happy), after);
}

async function run(base) {
  const browser = await engine.launch(launchOptions(engine));
  try {
    for (const calm of [false, true]) {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: calm ? "no-preference" : "reduce" });
      const errors = [];
      page.on("pageerror", e => errors.push(e.message));
      page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
      if (calm) {
        await page.goto(base + "#/settings/appearance");
        await page.getByRole("radio", { name: "Calm" }).click();
        await page.evaluate(() => { location.hash = "#/home"; });
      } else await page.goto(base + "#/home");
      await check(page, calm ? "Calm" : "reduced motion");
      ok(`${calm ? "Calm" : "reduced motion"}: no page errors`, errors.length === 0, errors);
      await page.close();
    }
  } finally {
    await browser.close();
  }
}

if (process.env.PORT) await run(`http://127.0.0.1:${process.env.PORT}/`);
else await withApp(run);
process.exit(failed ? 1 : 0);
