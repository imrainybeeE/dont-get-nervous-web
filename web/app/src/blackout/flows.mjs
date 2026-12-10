// Real-browser Blackout demo flows and regressions; each check uses a fresh page.
// From web/: node app/src/blackout/flows.mjs [chromium|webkit] [--base URL] [--shots DIR]
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium, webkit } from "playwright";
import { withApp } from "../../scripts/review.mjs";

const args = process.argv.slice(2);
const engine = args[0] && !args[0].startsWith("--") ? args.shift() : "chromium";
let base;
let shots;
for (let i = 0; i < args.length; i += 2) {
  const [flag, value] = args.slice(i, i + 2);
  if (!value || value.startsWith("--")) throw new Error("Missing value for " + flag);
  if (flag === "--base") base = value;
  else if (flag === "--shots") shots = value;
  else throw new Error("Unknown option: " + flag);
}
assert.ok(engine === "chromium" || engine === "webkit", "Use chromium or webkit");
if (shots) await mkdir(shots, { recursive: true });

const overlay = ".blackout";
const words = ".bo-w";
const summary = ".bo-demo-summary";
const pauseButton = "nav.bo-controls button:first-child";

async function until(page, why, predicate, arg, timeout = 3000) {
  try {
    await page.waitForFunction(predicate, arg, { timeout });
  } catch (error) {
    throw new Error(why + ": " + error.message.split("\n")[0]);
  }
}
async function phase(page, expected, timeout = 3000) {
  await until(page, "session did not become " + expected,
    expected => window.blackout?.session?.phase === expected, expected, timeout);
}
async function focused(page, selector) {
  await until(page, "focus did not return to " + selector,
    selector => document.activeElement === document.querySelector(selector), selector);
}
async function enter(page, timeout = 3000) {
  await page.keyboard.press("b");
  await phase(page, "listening", timeout);
  assert.equal(await page.locator(overlay).count(), 1, "Blackout overlay missing");
}
async function countAtLeast(page, selector, min = 1, timeout = 3000) {
  await until(page, "expected at least " + min + " " + selector,
    ({ selector, min }) => document.querySelectorAll(selector).length >= min, { selector, min }, timeout);
}
async function closed(page, timeout = 3000) {
  await page.locator(overlay).waitFor({ state: "detached", timeout });
  assert.equal(await page.evaluate(() => window.blackout?.session), undefined, "closed session still exposed");
}
async function marked(page) {
  await countAtLeast(page, ".bo-demo-tok.miss");
  await countAtLeast(page, ".bo-demo-tok.skip");
  assert.match(await page.locator(summary).textContent(), /^Last take:/);
  await focused(page, ".dgn-button");
}
async function noSummary(page) {
  assert.equal(await page.locator(summary).count(), 0, "discarded take was reported");
}
async function shot(page, name) {
  if (shots) await page.screenshot({ path: join(shots, engine + "-" + name + ".png") });
}

const checks = [
  ["enter-with-B", {}, async page => {
    await enter(page, 800);
    await focused(page, overlay);
  }],
  ["natural-finish", { speed: 3 }, async page => {
    await enter(page);
    await closed(page, 30000);
    await marked(page);
    await shot(page, "natural-finish");
  }],
  ["controls", {}, async page => {
    await enter(page);
    assert.equal(await page.locator("nav.bo-controls.shown").count(), 0, "controls initially shown");
    await page.mouse.move(180, 140);
    await countAtLeast(page, "nav.bo-controls.shown");
    await page.waitForTimeout(2300);
    assert.equal(await page.locator("nav.bo-controls.shown").count(), 0, "controls did not auto-hide");
  }],
  ["exit-contract", {}, async page => {
    await page.locator(".dgn-button").focus();
    await enter(page);
    const scene = page.locator(".bo-scene");
    const exit = page.locator(".bo-exit");
    assert.equal(await scene.getAttribute("role"), "dialog");
    assert.equal(await scene.getAttribute("aria-modal"), "true");
    assert.equal(await scene.getAttribute("aria-label"), "Blackout rehearsal. Press Escape or use Exit to leave.");
    assert.equal(await page.locator(".bo-demo").evaluate(el => el.inert), true);
    assert.equal(await exit.count(), 1);
    assert.equal(await exit.evaluate(el => el.classList.contains("shown")), true);
    const bounds = await exit.boundingBox();
    assert.ok(bounds.width >= 44 && bounds.height >= 44);
    assert.equal(Math.round(1280 - bounds.x - bounds.width), 16);
    assert.equal(Math.round(bounds.y), 16);
    await until(page, "Exit did not fade out", () => {
      const style = getComputedStyle(document.querySelector(".bo-exit"));
      return style.opacity === "0" && style.pointerEvents === "none";
    }, undefined, 4000);
    await page.mouse.click(700, 450);
    await until(page, "stage click did not reveal Exit", () => document.querySelector(".bo-exit")?.classList.contains("shown"));
    assert.equal(await scene.count(), 1);
    await page.keyboard.press("Tab");
    await focused(page, ".bo-exit");
    await page.waitForTimeout(2700);
    assert.equal(await exit.evaluate(el => getComputedStyle(el).opacity), "1");
    await page.keyboard.press("Space");
    await until(page, "workspace recovery did not start during fade", () =>
      document.querySelector(".bo-demo")?.dataset.recovering === "true" && !!document.querySelector(".bo-scene"));
    await closed(page);
    await focused(page, ".dgn-button");
  }],
  ["exit-touch", { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, async page => {
    await enter(page);
    await until(page, "Exit did not hide", () => getComputedStyle(document.querySelector(".bo-exit")).pointerEvents === "none", undefined, 4000);
    await page.touchscreen.tap(200, 440);
    await until(page, "tap did not reveal Exit", () => document.querySelector(".bo-exit")?.classList.contains("shown"));
    await page.locator(".bo-exit").tap();
    await closed(page);
  }],
  ["exit-live-motion", {}, async page => {
    await enter(page);
    const duration = () => page.locator(".bo-exit").evaluate(el => getComputedStyle(el).transitionDuration);
    assert.equal(await duration(), "0.2s");
    await page.emulateMedia({ reducedMotion: "reduce" });
    assert.equal(await duration(), "0.12s");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.evaluate(() => { document.documentElement.dataset.motion = "calm"; });
    assert.equal(await duration(), "0.12s");
    await page.evaluate(() => { delete document.documentElement.dataset.motion; });
    assert.equal(await duration(), "0.2s");
    await page.keyboard.press("Tab");
    await focused(page, ".bo-exit");
    await page.keyboard.press("Enter");
    await until(page, "workspace recovery did not start", () => document.querySelector(".bo-demo")?.dataset.recovering === "true");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await closed(page);
    assert.match(await page.locator(summary).textContent(), /^Last take:/);
  }],
  ["peek", {}, async page => {
    await enter(page);
    await page.keyboard.press("Space");
    await until(page, "Space did not show a ghost", () => document.querySelector(".bo-ghost")?.style.opacity === "1");
  }],
  ["pause-resume", {}, async page => {
    await enter(page);
    await countAtLeast(page, words, 3);
    await page.keyboard.press("p");
    await phase(page, "paused");
    await until(page, "paused status or Resume button missing", () =>
      document.querySelector(".bo-status")?.textContent === "Paused" &&
      document.querySelector("nav.bo-controls button")?.textContent === "Resume");
    const count = await page.locator(words).count();
    await shot(page, "pause-resume");
    await page.waitForTimeout(1500);
    assert.equal(await page.locator(words).count(), count, "words changed while paused");
    await page.keyboard.press("p");
    await phase(page, "listening");
    await countAtLeast(page, words, count + 1);
  }],
  ["restart-while-paused", {}, async page => {
    await enter(page);
    await countAtLeast(page, words, 3);
    await page.keyboard.press("p");
    await phase(page, "paused");
    await page.evaluate(() => { window.__previousTake = window.blackout.session; });
    await page.keyboard.press("r");
    await until(page, "restart did not replace the paused session", () =>
      window.blackout?.session && window.blackout.session !== window.__previousTake);
    await phase(page, "listening");
    assert.equal(await page.locator(".blackout.is-paused").count(), 0, "new take still marked paused");
    assert.equal(await page.locator(pauseButton).textContent(), "Pause");
    assert.equal(await page.locator(".bo-status").count(), 0, "stale paused status");
  }],
  ["start-over", {}, async page => {
    await enter(page);
    await countAtLeast(page, words, 4);
    await page.evaluate(() => { window.__previousTake = window.blackout.session; });
    await page.keyboard.press("r");
    await until(page, "restart did not clear the words and replace the session", () =>
      window.blackout?.session && window.blackout.session !== window.__previousTake &&
      document.querySelectorAll(".bo-w").length <= 1);
    await phase(page, "listening");
    await countAtLeast(page, words, 3);
  }],
  ["exit-right-after-start-over", {}, async page => {
    await enter(page);
    await page.waitForTimeout(2000);
    await page.keyboard.press("r");
    await page.waitForTimeout(50);
    await page.keyboard.press("Escape");
    await closed(page);
    await noSummary(page);
  }],
  ["exit-during-dim", {}, async page => {
    await page.keyboard.press("b");
    await page.locator(overlay).waitFor({ state: "attached" });
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => window.blackout.session.phase), "ready", "Escape must occur during dim");
    await page.keyboard.press("Escape");
    await closed(page);
    await noSummary(page);
  }],
  ["escape-mid-take", {}, async page => {
    await enter(page);
    await page.waitForTimeout(3000);
    await page.keyboard.press("Escape");
    await closed(page);
    assert.match(await page.locator(summary).textContent(), /^Last take:/);
    await focused(page, ".dgn-button");
  }],
  ["last-word-wrong-still-turns-red", { speed: 3 }, async page => {
    // Replace only the last spoken word at the real session transcript seam; observe the same held DOM word turn red.
    await page.keyboard.press("b");
    await page.locator(overlay).waitFor({ state: "attached" });
    const last = await page.evaluate(() => {
      const session = window.blackout.session;
      if (session.phase !== "ready") throw new Error("missed the transcript setup window");
      const last = session.document.tokens.at(-1).text;
      const handle = session.handle.bind(session);
      window.__lastFinalReplaced = false;
      session.handle = event => {
        if (event.kind === "volatile" || event.kind === "final") {
          const replace = event.words.some(word => word.text === last);
          if (replace) {
            if (event.kind === "final") window.__lastFinalReplaced = true;
            event = { ...event, words: event.words.map(word =>
              word.text === last ? { ...word, text: "zebra" } : word) };
          }
        }
        handle(event);
      };
      return last;
    });
    await phase(page, "listening");
    await until(page, "last word never landed held", last => {
      const token = window.blackout?.session?.tokens.at(-1);
      const word = [...document.querySelectorAll(".bo-w.unsure")].find(word =>
        [...word.querySelectorAll(".bo-l")].map(letter => letter.textContent).join("").replace(/[^\p{L}\p{N}]/gu, "") === last);
      if (!word || token?.status.kind !== "substituted") return false;
      window.__heldLastWord = word;
      return true;
    }, last, 25000);
    await until(page, "the same held final word did not turn red and flash before closing", () => {
      const word = window.__heldLastWord;
      return window.__lastFinalReplaced && word?.isConnected && word.classList.contains("miss") &&
        !word.classList.contains("unsure") && word.querySelector(".bo-heard")?.textContent === "zebra" &&
        document.querySelector(".bo-flash")?.getAnimations().some(animation => animation.playState === "running");
    }, undefined, 3000);
    await shot(page, "last-word-wrong-still-turns-red");
    await closed(page);
  }],
  ["session-ends-with-blackout", {}, async page => {
    await enter(page);
    await page.waitForTimeout(2000);
    await page.evaluate(() => { window.__exitedTake = window.blackout.session; });
    await page.keyboard.press("Escape");
    await closed(page);
    assert.equal(await page.evaluate(() => window.__exitedTake.phase), "finished", "exited session is still active");
  }],
  ["reduced-motion", { speed: 3, reducedMotion: "reduce" }, async page => {
    await page.evaluate(() => {
      window.__stageMotion = { frames: 0, running: 0 };
      const sample = () => {
        const stage = document.querySelector(".bo-stage");
        if (stage) {
          window.__stageMotion.frames++;
          if (stage.getAnimations().some(animation => animation.playState === "running")) window.__stageMotion.running++;
        }
        requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
    await enter(page);
    await closed(page, 30000);
    const motion = await page.evaluate(() => window.__stageMotion);
    assert.ok(motion.frames > 0, "never sampled stage");
    assert.equal(motion.running, 0, "stage animation running on " + motion.running + " frames");
    await marked(page);
  }],
  ["phone", { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, async page => {
    await enter(page);
    await page.waitForTimeout(6500);
    assert.ok(await page.locator(".bo-w.miss").count() >= 1, "no red word at 6.5s");
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(width <= 390, "document scrollWidth " + width + " exceeds 390");
    await shot(page, "phone");
  }],
  ["focus-ring-corners", {}, async page => {
    await enter(page);
    await focused(page, overlay);
    assert.equal(await page.locator(overlay).evaluate(el => getComputedStyle(el).borderRadius), "0px");
  }],
];

async function runChecks(baseURL) {
const url = new URL("/src/blackout/demo/index.html", baseURL);
const browser = await { chromium, webkit }[engine].launch();
let failures = 0;
try {
  for (const [name, options, run] of checks) {
    const { speed = 1, ...contextOptions } = options;
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...contextOptions });
    let unavailable = false;
    const errors = [];
    try {
      const page = await context.newPage();
      page.on("pageerror", error => errors.push("pageerror: " + error.message));
      page.on("console", message => {
        if (message.type() === "error") errors.push("console: " + message.text());
      });
      const demo = new URL(url);
      demo.searchParams.set("speed", String(speed));
      demo.searchParams.set("lang", "en");
      try {
        const response = await page.goto(demo.href, { timeout: 60000 });
        if (!response?.ok()) throw new Error("HTTP " + response?.status());
      } catch (error) {
        unavailable = true;
        throw new Error("demo unavailable: " + error.message);
      }
      await until(page, "demo did not initialise", () => typeof window.startDemo === "function" &&
        !!document.querySelector(".dgn-button"), undefined, 10000);
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      await run(page);
      assert.equal(errors.length, 0, errors.join(" | "));
      console.log("PASS " + name);
    } catch (error) {
      failures++;
      const message = error.message.replace(/\s+/g, " ").trim();
      console.log("FAIL " + name + ": " + message + (errors.length ? " | " + errors.join(" | ") : ""));
    } finally {
      await context.close();
    }
    if (unavailable) break;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error("HTTP " + response.status);
      await response.body?.cancel();
    } catch (error) {
      failures++;
      console.log("FAIL demo-unavailable: " + error.message);
      break;
    }
  }
} finally {
  await browser.close();
}
process.exitCode = failures ? 1 : 0;
}

if (base) await runChecks(base);
else await withApp(runChecks);
