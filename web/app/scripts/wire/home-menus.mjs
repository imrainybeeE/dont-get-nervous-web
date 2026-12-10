// Home's card menu and account menu open as the workspace's do (they rise and grow from their button on a spring, then
// fade out on close); with reduced motion they only fade. Home's account circle draws the workspace's person.
// Usage: [REDUCED=1] node app/scripts/wire/home-menus.mjs [chromium|webkit]   (PORT=<port> reuses a running dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const { chromium, webkit } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
const reduced = !!process.env.REDUCED;
let failed = 0;
const ok = (name, pass, detail) => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${name}${pass || detail === undefined ? "" : "  " + JSON.stringify(detail)}`); };

// Samples `selector`'s opacity and scale on every frame for `ms`, starting at the next press.
const arm = (page, selector, ms) => page.evaluate(({ selector, ms }) => {
  window.__menu = new Promise(resolve => {
    const start = () => {
      removeEventListener("click", start, true); removeEventListener("keydown", start, true);
      const t0 = performance.now(), frames = [];
      const step = () => {
        const el = document.querySelector(selector);
        const style = el && getComputedStyle(el), m = style && new DOMMatrixReadOnly(style.transform === "none" ? undefined : style.transform);
        frames.push(el ? { t: Math.round(performance.now() - t0), opacity: Number(style.opacity), scale: Number(Math.hypot(m.a, m.b).toFixed(3)), inert: el.inert } : { t: Math.round(performance.now() - t0), gone: true });
        if (performance.now() - t0 < ms) requestAnimationFrame(step); else resolve(frames);
      };
      requestAnimationFrame(step);
    };
    addEventListener("click", start, true); addEventListener("keydown", start, true);
  });
}, { selector, ms });

function judgeOpen(label, frames) {
  const shown = frames.filter(f => !f.gone);
  if (reduced) ok(`${label} fades in without growing (reduced)`, shown.length > 0 && shown.every(f => f.scale > .999) && shown[0].opacity < 1 && shown.at(-1).opacity === 1, shown.slice(0, 5));
  else ok(`${label} grows in on a spring`, shown.length > 0 && shown[0].scale < .97 && shown.at(-1).scale === 1 && shown.at(-1).opacity === 1, shown.slice(0, 5));
}
function judgeClose(label, frames) {
  const leaving = frames.filter(f => !f.gone);
  ok(`${label} fades out, inert, then goes`, leaving.length > 0 && leaving.every(f => f.inert) && leaving.some(f => f.opacity < 1) && frames.at(-1).gone, frames.slice(0, 6));
}

async function run(base) {
  const browser = await engine.launch(launchOptions(engine));
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: reduced ? "reduce" : "no-preference" });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
    await page.goto(base + "?demo");
    await page.waitForSelector("#script p", { timeout: 60000 });
    const workspacePerson = await page.evaluate(() => document.querySelector("#account svg")?.innerHTML);
    await page.evaluate(() => { location.hash = "#/home"; });
    await page.getByRole("heading", { name: "Your speeches" }).waitFor({ timeout: 15000 });
    await page.waitForTimeout(800);
    const homePerson = await page.evaluate(() => document.querySelector(".home-account .account svg")?.innerHTML);
    ok("Home's account circle draws the workspace's person", !!workspacePerson && homePerson === workspacePerson, { homePerson, workspacePerson });

    await page.locator(".home-document").first().hover();
    await arm(page, ".home-card-menu", 500);
    await page.locator(".home-more").first().click();
    judgeOpen("the card menu", await page.evaluate(() => window.__menu));
    await page.waitForTimeout(300);
    await arm(page, ".home-card-menu", 400);
    await page.keyboard.press("Escape");
    judgeClose("the card menu", await page.evaluate(() => window.__menu));

    await arm(page, ".home-account-menu", 500);
    await page.locator(".home-account .account").click();
    judgeOpen("the account menu", await page.evaluate(() => window.__menu));
    await page.waitForTimeout(300);
    await arm(page, ".home-account-menu", 400);
    await page.keyboard.press("Escape");
    judgeClose("the account menu", await page.evaluate(() => window.__menu));
    ok("Escape gives focus back to the account circle", await page.evaluate(() => document.activeElement?.id === "account"));
    ok("no page errors", errors.length === 0, errors);
  } finally {
    await browser.close();
  }
}

if (process.env.PORT) await run(`http://127.0.0.1:${process.env.PORT}/`);
else await withApp(run);
process.exit(failed ? 1 : 0);
