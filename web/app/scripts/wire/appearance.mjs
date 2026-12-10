// Do the Appearance settings take effect in the workspace, not just save? Text size, screen shake on a miss,
// calm motion (the app's setting and the system's reduced motion): no shakes and no transform animations on words,
// and in Blackout: sparks only with Particles on, the screen jolt only with Screen shake on.
// Usage: node app/scripts/wire/appearance.mjs [chromium|webkit]   (starts its own dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { requireWorkspace } from "../capture.mjs";
import { launchOptions } from "../browsers.mjs";
const { chromium, webkit } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
let failed = 0;
const ok = (name, pass, detail = "") => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${name}${detail === "" ? "" : "  " + JSON.stringify(detail)}`); };

await withApp(async base => {
  const browser = await engine.launch(launchOptions(engine));
  // A fresh page with these appearance preferences stored before the app reads them.
  const open = async (preferences, reducedMotion = "no-preference") => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion });
    await context.addInitScript(p => { try { localStorage.setItem("dgn.appearance", JSON.stringify(p)); } catch {} }, preferences);
    const page = await context.newPage();
    await page.addInitScript(() => {
      Object.defineProperty(window, "lookDemo", { configurable: true, get: () => window.appDemo });
      // Count spark strokes on Blackout's canvas.
      window.sparkStrokes = 0;
      const stroke = CanvasRenderingContext2D.prototype.stroke;
      CanvasRenderingContext2D.prototype.stroke = function (...args) { if (this.canvas.classList.contains("bo-sparks")) window.sparkStrokes++; return stroke.apply(this, args); };
    });
    await page.goto(base + "?demo#/");
    await requireWorkspace(page, "app", 20000);
    await page.waitForSelector("#col p", { timeout: 10000 });
    await page.waitForTimeout(1500);
    return { page, close: () => context.close() };
  };
  // Rehearse the demo take until a word is missed, watching the slab's offset and any transform animations on words.
  const rehearse = page => page.evaluate(() => new Promise(resolve => {
    const slab = document.querySelector("#slab"), col = document.querySelector("#col");
    let maxShift = 0, wordTransforms = 0, missed = false;
    const seen = new WeakSet();
    const start = performance.now();
    const tick = () => {
      const m = /translateX\((-?[\d.]+)px\)/.exec(slab?.style.transform ?? "");
      if (m) maxShift = Math.max(maxShift, Math.abs(Number(m[1])));
      for (const animation of col?.getAnimations({ subtree: true }) ?? []) {
        if (seen.has(animation)) continue;
        seen.add(animation);
        const frames = animation.effect?.getKeyframes?.() ?? [];
        if (frames.some(f => (f.transform && f.transform !== "none") || f.scale || f.translate)) wordTransforms++;
      }
      missed ||= !!col?.querySelector(".w.miss");
      if (performance.now() - start > (missed ? 9000 : 12000)) { window.lookDemo.rehearse(); resolve({ maxShift, wordTransforms, missed }); }
      else requestAnimationFrame(tick);
    };
    window.lookDemo.rehearse();
    tick();
  }));

  // Blackout's demo take: spark strokes, and whether the stage ever jolted.
  const blackout = page => page.evaluate(() => new Promise(resolve => {
    let jolts = 0;
    const seen = new WeakSet();
    const start = performance.now();
    window.lookDemo.blackout();
    const tick = () => {
      for (const animation of document.querySelector(".bo-stage")?.getAnimations() ?? []) {
        if (seen.has(animation)) continue;
        seen.add(animation);
        if ((animation.effect?.getKeyframes?.() ?? []).some(f => /translate3d\(-/.test(f.transform ?? ""))) jolts++;
      }
      if (performance.now() - start > 14000) resolve({ jolts, sparks: window.sparkStrokes, misses: document.querySelectorAll(".bo-word.bo-wrong, .bo-miss, [data-kind=missed]").length });
      else requestAnimationFrame(tick);
    };
    tick();
  }));

  // Close the coach, then open it: is it at full width a frame later, and did opening start an opacity fade?
  const openCoach = page => page.evaluate(async () => {
    const coach = document.querySelector("#coach"), toggle = document.querySelector("#toggle-coach");
    const frames = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    if (coach.getBoundingClientRect().width > 0) { toggle.click(); await new Promise(r => setTimeout(r, 800)); }
    const closed = coach.getBoundingClientRect().width;
    toggle.click();
    const fades = coach.getAnimations().filter(a => (a.effect?.getKeyframes?.() ?? []).some(f => f.opacity !== undefined)).length;
    await frames();
    return { closed, opened: coach.getBoundingClientRect().width, full: coach.firstElementChild?.getBoundingClientRect().width ?? 0, fades };
  });

  try {
    for (const [size, px] of [[1, 24], [3, 32], [5, 44]]) {
      const { page, close } = await open({ textSize: size });
      const font = await page.locator("#col p").first().evaluate(e => parseFloat(getComputedStyle(e).fontSize));
      ok(`text size ${size} sets the script to ${px}px`, Math.abs(font - px) < 0.5, font);
      await close();
    }

    const off = await open({ screenShake: false, motion: "full" });
    const quiet = await rehearse(off.page);
    ok("a take with misses ran", quiet.missed, quiet);
    ok("screen shake off: the slab does not move on a miss", quiet.maxShift === 0, quiet);
    await off.close();

    const on = await open({ screenShake: true, motion: "full" });
    const shaken = await rehearse(on.page);
    ok("screen shake on: the slab moves on a miss", shaken.missed && shaken.maxShift > 0, shaken);
    ok("full motion: words animate", shaken.wordTransforms > 0, shaken);
    await on.close();

    for (const [label, preferences, reduced] of [["calm motion (app)", { screenShake: true, motion: "calm" }, "no-preference"], ["reduced motion (system)", { screenShake: true, motion: "full" }, "reduce"]]) {
      const run = await open(preferences, reduced);
      const result = await rehearse(run.page);
      ok(`${label}: no shake even with screen shake on`, result.maxShift === 0, result);
      ok(`${label}: no transform animations on words`, result.wordTransforms === 0, result);
      const panel = await openCoach(run.page);
      ok(`${label}: the coach opens in place and fades in`, panel.closed === 0 && panel.full > 0 && Math.abs(panel.opened - panel.full) < 1 && panel.fades === 1, panel);
      await run.close();
    }
    const sliding = await open({ motion: "full" });
    const slid = await openCoach(sliding.page);
    ok("full motion: the coach slides open without a fade", slid.closed === 0 && slid.opened < slid.full - 1 && slid.fades === 0, slid);
    await sliding.close();

    const plain = await open({ screenShake: false, particles: false, motion: "full" });
    const still = await blackout(plain.page);
    ok("Blackout with Particles off draws no sparks", still.sparks === 0, still);
    ok("Blackout with Screen shake off never jolts", still.jolts === 0, still);
    await plain.close();
    const lively = await open({ screenShake: true, particles: true, motion: "full" });
    const busy = await blackout(lively.page);
    ok("Blackout with Particles on draws sparks", busy.sparks > 0, busy);
    ok("Blackout with Screen shake on jolts on a miss", busy.jolts > 0, busy);
    await lively.close();
  } finally { await browser.close(); }
});
console.log(failed ? `${failed} failed` : "all passed");
process.exitCode = failed ? 1 : 0;
