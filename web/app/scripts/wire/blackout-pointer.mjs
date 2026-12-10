// Blackout keeps its buttons hidden until the pointer moves; then Pause and Exit both appear (plan 4.5), without
// peeking at a word, and fade again a few seconds later. On touch, the first tap is what brings them back.
// Usage: node app/scripts/wire/blackout-pointer.mjs [chromium|webkit]   (starts its own dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const { chromium, webkit } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
let failed = 0;
const ok = (name, pass, detail = "") => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${name}${detail === "" ? "" : "  " + JSON.stringify(detail)}`); };

await withApp(async base => {
  const browser = await engine.launch(launchOptions(engine));
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(base + "?demo");
  await page.waitForSelector("#script p", { timeout: 20000 }); await page.waitForTimeout(800);
  await page.mouse.move(720, 450);
  await page.keyboard.press("b");
  await page.waitForSelector(".bo-scene", { timeout: 5000 });
  await page.waitForTimeout(4500);
  const shown = () => page.evaluate(() => ({
    exit: document.querySelector(".bo-exit")?.classList.contains("shown") ?? false,
    pause: document.querySelector(".bo-controls")?.classList.contains("shown") ?? false,
    ghost: document.querySelector(".bo-ghost")?.textContent ?? "",
  }));
  const idle = await shown();
  ok("at rest, no buttons show", !idle.exit && !idle.pause, idle);
  await page.mouse.move(760, 520, { steps: 4 }); await page.waitForTimeout(250);
  const moved = await shown();
  ok("moving the pointer shows Pause and Exit", moved.exit && moved.pause, moved);
  ok("and doesn't peek at the next word", moved.ghost === idle.ghost, moved.ghost);
  await page.waitForTimeout(3200);
  const later = await shown();
  ok("they fade again when the pointer rests", !later.exit && !later.pause, later);
  await page.keyboard.press("Escape");

  // On touch (iPad), the first tap only brings Pause and Exit back; a tap while they show peeks at the next word.
  const context = await browser.newContext({ viewport: { width: 1024, height: 1366 }, hasTouch: true });
  const touch = await context.newPage();
  touch.on("pageerror", e => errors.push(e.message));
  await touch.goto(base + "?demo");
  await touch.waitForSelector("#script p", { timeout: 20000 }); await touch.waitForTimeout(800);
  await touch.keyboard.press("b");
  await touch.waitForSelector(".bo-scene", { timeout: 5000 });
  await touch.waitForTimeout(4500);
  const ghost = () => touch.evaluate(() => document.querySelector(".bo-ghost")?.textContent ?? "");
  const before = await ghost();
  await touch.touchscreen.tap(512, 683); await touch.waitForTimeout(300);
  const tapped = await touch.evaluate(() => ({ exit: document.querySelector(".bo-exit")?.classList.contains("shown") ?? false, pause: document.querySelector(".bo-controls")?.classList.contains("shown") ?? false }));
  ok("on touch, a first tap shows Pause and Exit", tapped.exit && tapped.pause, tapped);
  ok("without peeking at the next word", (await ghost()) === before, await ghost());
  await touch.touchscreen.tap(512, 683); await touch.waitForTimeout(300);
  ok("a tap while they show peeks", (await ghost()) !== before, await ghost());
  await touch.keyboard.press("Escape");
  await context.close();
  ok("no page errors", errors.length === 0, errors);
  await browser.close();
});
console.log(failed ? `${failed} failed` : "all passed");
process.exitCode = failed ? 1 : 0;
