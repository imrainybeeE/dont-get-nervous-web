// Moving between screens: Settings slides in over the screen it was opened from (which stays, inert, underneath) and
// slides away on Close or Escape from the next frame; opening a speech from Home grows its card into the page, and the
// logo closes the page back into its card, even on the first return before Home has drawn its cards. The card takes
// part as its blank surface and the logo and account circle move between their places, so nothing shows twice. With
// reduced motion each is a short fade. Keys pressed in Settings stay in Settings.
// Usage: [REDUCED=1] node app/scripts/wire/screen-motion.mjs [chromium|webkit]   (PORT=<port> reuses a running dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const { chromium, webkit } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
const reduced = !!process.env.REDUCED;
let failed = 0;
const ok = (name, pass, detail) => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${name}${pass || detail === undefined ? "" : "  " + JSON.stringify(detail)}`); };

// Arms a recorder that starts at the next press (click or key) and samples every frame for `ms`.
const arm = (page, ms) => page.evaluate(ms => {
  window.__frames = new Promise(resolve => {
    const start = () => {
      removeEventListener("click", start, true); removeEventListener("keydown", start, true);
      const t0 = performance.now(), frames = [];
      const step = () => {
        const slab = document.querySelector(".settings-slab"), layer = document.querySelector(".settings-desk");
        const shade = document.querySelector(".settings-backdrop");
        const route = document.getAnimations().filter(a => String(a.effect?.pseudoElement ?? "").includes("view-transition"));
        frames.push({
          t: performance.now() - t0,
          x: slab ? slab.getBoundingClientRect().left : null,
          layer: layer ? Number(getComputedStyle(layer).opacity) : null,
          shade: shade ? Number(getComputedStyle(shade).opacity) : null,
          under: document.querySelector(".route-under")?.inert ?? null,
          blank: (() => { const card = document.querySelector("[data-route-card]"); return card && document.documentElement.dataset.routeMotion ? [...card.children].every(c => getComputedStyle(c).visibility === "hidden") : null; })(),
          groups: route.map(a => a.effect.pseudoElement),
          longest: Math.max(0, ...route.map(a => Number(a.effect.getComputedTiming().duration) || 0)),
        });
        if (performance.now() - t0 < ms) requestAnimationFrame(step); else resolve(frames);
      };
      requestAnimationFrame(step);
    };
    addEventListener("click", start, true); addEventListener("keydown", start, true);
  });
}, ms);
const frames = page => page.evaluate(() => window.__frames);

async function run(base) {
  const browser = await engine.launch(launchOptions(engine));
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: reduced ? "reduce" : "no-preference" });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
    await page.goto(base + "?demo");
    await page.waitForSelector("#script p", { timeout: 60000 });
    await page.waitForTimeout(1000);
    const width = 1440;

    // Settings in, from the workspace's account menu.
    await page.locator("#account").click();
    const item = page.locator("#account-menu").getByRole("menuitem", { name: "Settings", exact: true });
    await item.waitFor();
    await page.waitForTimeout(500);
    await arm(page, 900);
    await item.click();
    let f = await frames(page);
    let shown = f.filter(x => x.x !== null);
    const rest = shown.at(-1)?.x;
    if (reduced) {
      ok("reduced: Settings doesn't move", shown.length > 0 && shown.every(x => Math.abs(x.x - rest) < 1), shown.map(x => Math.round(x.x)));
      const faded = shown.filter(x => x.layer < .99);
      ok("reduced: Settings fades in, within about 120 ms", faded.length > 0 && faded.at(-1).t - shown[0].t <= 160, faded.map(x => [Math.round(x.t), x.layer.toFixed(2)]));
    } else {
      ok("Settings starts off to the right", shown.length > 0 && shown[0].x > width * .6, shown.slice(0, 3).map(x => Math.round(x.x)));
      const path = shown.map(x => Math.round(x.x));
      ok("Settings slides in, never back the way it came", path.every((x, i) => i === 0 || x <= path[i - 1] + 1) && path.filter((x, i) => i && x < path[i - 1]).length >= 4, path);
      ok("the desk fades in behind it", shown[0].shade < .5 && shown.at(-1).shade > .99, shown.map(x => x.shade?.toFixed(2)));
      const landed = shown.find(x => Math.abs(x.x - rest) < 2);
      ok("Settings lands within 500 ms", !!landed && landed.t - shown[0].t < 500, landed && Math.round(landed.t - shown[0].t));
    }
    ok("the screen it came from stays underneath, inert", f.at(-1).under === true);
    ok("focus is in Settings", await page.evaluate(() => !!document.activeElement?.closest(".settings-desk")));
    await page.keyboard.press("r");
    await page.waitForTimeout(300);
    ok("R in Settings doesn't start a take underneath", await page.evaluate(() => document.querySelector("#app")?.dataset.mode !== "rehearse"));
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press("b");
    await page.waitForTimeout(300);
    ok("with focus nowhere, B doesn't open Blackout underneath", await page.evaluate(() => !document.querySelector(".blackout, #blackout-scene, [data-blackout]") || !!document.querySelector(".settings-desk")));

    // Escape: Settings leaves from the next frame and the workspace is live again.
    await page.locator(".settings-slab").focus();
    await arm(page, 900);
    await page.keyboard.press("Escape");
    f = await frames(page);
    shown = f.filter(x => x.x !== null);
    if (reduced) ok("reduced: Escape fades Settings out without moving it", shown.length > 0 && shown.every(x => Math.abs(x.x - rest) < 1) && f.at(-1).x === null, shown.map(x => [Math.round(x.t), x.layer]));
    else {
      const moved = shown.find(x => x.x > rest + 2);
      ok("Escape moves Settings by the second frame", !!moved && moved.t < 50, shown.slice(0, 4).map(x => [Math.round(x.t), Math.round(x.x)]));
      ok("Settings slides off to the right and is gone", shown.at(-1).x > width * .9 && f.at(-1).x === null, shown.map(x => Math.round(x.x)));
    }
    const live = f.find(x => x.under === false);
    ok("the workspace is live again within 150 ms", !!live && live.t < 150, live && Math.round(live.t));
    ok("focus goes back to the account button", await page.evaluate(() => document.activeElement?.id === "account"));

    // Logo -> Home, the first time this session: the page closes into its card once Home draws it (reduced: a crossfade).
    await page.locator("#logo").hover();
    await page.waitForTimeout(500);
    await arm(page, 700);
    await page.locator("#logo").click();
    f = await frames(page);
    const toHome = [...new Set(f.flatMap(x => x.groups))];
    if (reduced) ok("reduced: the logo crossfades to Home", toHome.some(g => g.includes("(root)")) && !toHome.some(g => g.includes("dgn-")), toHome);
    else {
      ok("the first return closes the page into its card", toHome.includes("::view-transition-new(dgn-speech)") && toHome.includes("::view-transition-old(dgn-speech)"), toHome);
      ok("the card it closes into is a blank surface until it lands", f.some(x => x.blank === true) && !f.some(x => x.blank === false), f.map(x => x.blank));
    }
    const fade = Math.max(...f.map(x => x.longest));
    ok(reduced ? "reduced: the crossfade lasts about 100 ms" : "the crossfade is short (at most 350 ms)", reduced ? fade > 0 && fade <= 130 : fade > 0 && fade <= 360, fade);
    await page.getByRole("heading", { name: "Your speeches" }).waitFor();
    await page.waitForTimeout(1200);

    // Card -> speech: the card grows into the page (reduced: a crossfade only).
    await arm(page, 800);
    await page.locator(".home-document").first().click();
    f = await frames(page);
    const opening = [...new Set(f.flatMap(x => x.groups))];
    if (reduced) ok("reduced: opening a speech is a crossfade only", opening.some(g => g.includes("(root)")) && !opening.some(g => g.includes("dgn-speech")), opening);
    else {
      ok("opening a speech grows its card into the page", opening.some(g => g === "::view-transition-group(dgn-speech)"), opening);
      ok("the growing card is a blank surface, so its text never lies over the page's", f.some(x => x.blank === true) && !f.some(x => x.blank === false), f.map(x => x.blank));
      ok("the logo and account circle move to their places instead of showing twice", opening.includes("::view-transition-group(dgn-logo)") && opening.includes("::view-transition-group(dgn-account)"), opening);
    }
    await page.waitForSelector("#script p");
    await page.waitForTimeout(800);
    ok("the slab is drawn again after the transition", await page.evaluate(() => {
      const canvas = document.querySelector(".slab-renderer");
      return !document.documentElement.dataset.routeMotion && (!canvas || getComputedStyle(canvas).visibility !== "hidden");
    }));

    // Back to Home a second time: the page closes back into its card.
    await page.locator("#logo").hover();
    await page.waitForTimeout(500);
    await arm(page, 700);
    await page.locator("#logo").click();
    f = await frames(page);
    const closing = [...new Set(f.flatMap(x => x.groups))];
    if (!reduced) {
      ok("the page closes back into its card", closing.includes("::view-transition-new(dgn-speech)") && closing.includes("::view-transition-old(dgn-speech)"), closing);
      ok("closing, the logo and account circle move instead of showing twice", closing.includes("::view-transition-group(dgn-logo)") && closing.includes("::view-transition-group(dgn-account)"), closing);
    }
    await page.getByRole("heading", { name: "Your speeches" }).waitFor();
    await page.waitForTimeout(800);
    ok("the card shows its contents again once the page has closed into it", await page.evaluate(() => !document.querySelector("[data-route-card]") &&
      [...document.querySelector(".home-document").children].every(c => getComputedStyle(c).visibility !== "hidden" && Number(getComputedStyle(c).opacity) === 1)));

    // Settings from Home, closed with its button: Home is there underneath, unchanged.
    const cards = await page.locator(".home-document").count();
    await page.locator("#account").click();
    await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
    await page.waitForTimeout(700);
    ok("Settings over Home keeps Home underneath", await page.locator(".route-under .home-screen").count() === 1);
    await page.getByRole("button", { name: "Close settings" }).click();
    await page.waitForTimeout(800);
    ok("closing Settings returns to the same Home", await page.locator(".home-document").count() === cards && !(await page.locator(".settings-desk").count()));
    // A sample opens, and Home is asked for again at once: the screen follows the latest route, not the first one.
    const fresh = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: reduced ? "reduce" : "no-preference" });
    await fresh.goto(base + "#/home");
    await fresh.getByRole("heading", { name: "Your speeches" }).waitFor({ timeout: 15000 });
    await fresh.waitForTimeout(500);
    await fresh.getByRole("button", { name: "English sample" }).click();
    await fresh.waitForFunction(() => location.hash.startsWith("#/doc/"), null, { timeout: 15000 });
    await fresh.evaluate(() => { location.hash = "#/home"; });
    await fresh.getByRole("heading", { name: "Your speeches" }).waitFor({ timeout: 15000 });
    await fresh.waitForTimeout(1500);
    ok("cut short, the screen follows the latest route", await fresh.evaluate(() => location.hash === "#/home" && !!document.querySelector(".home-screen") && !document.querySelector("#app")));
    await fresh.close();
    ok("no page errors", errors.length === 0, errors);
  } finally {
    await browser.close();
  }
}

if (process.env.PORT) await run(`http://127.0.0.1:${process.env.PORT}/`);
else await withApp(run);
process.exit(failed ? 1 : 0);
