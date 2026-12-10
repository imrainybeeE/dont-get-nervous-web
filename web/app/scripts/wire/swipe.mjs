// Edge swipes (Chromium touch): from the left edge opens the sidebar, from the right the coach; swiping a panel back
// closes it; a vertical swipe does neither. Run at iPad portrait and phone sizes.
import { createRequire } from "node:module";
import { launchOptions } from "../browsers.mjs";
const require = createRequire(new URL("../../../package.json", import.meta.url));
const { chromium } = require("playwright");
const sizes = [["iPad portrait", 820, 1180], ["phone", 390, 844]];
const browser = await chromium.launch(launchOptions(chromium));
const errors = [];
let failed = 0;
const ok = (label, pass, detail = "") => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${label}${detail ? "  " + detail : ""}`); };
for (const [name, width, height] of sizes) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: name === "phone" });
  const page = await context.newPage();
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(`http://127.0.0.1:${process.env.PORT ?? 5420}/?demo`);
  await page.waitForSelector("#script p", { timeout: 15000 });
  await page.waitForTimeout(900);
  const rings = () => page.evaluate(() => [...document.querySelectorAll(":focus-visible")].map(el => getComputedStyle(el))
    .filter(style => style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0 && !/rgba\(0, 0, 0, 0\)|transparent/.test(style.outlineColor)).length);
  const cdp = await context.newCDPSession(page);
  const swipe = async (x0, y0, x1, y1) => {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x0, y: y0 }] });
    for (let i = 1; i <= 8; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x0 + (x1 - x0) * i / 8, y: y0 + (y1 - y0) * i / 8 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForTimeout(700);
  };
  const state = () => page.evaluate(() => ({
    side: document.querySelector("#toggle-sidebar")?.getAttribute("aria-expanded") === "true",
    coach: document.querySelector("#toggle-coach")?.getAttribute("aria-expanded") === "true",
  }));
  const y = height / 2;
  // Start from a known layout: both panels closed.
  let s = await state();
  if (s.side) { await page.click("#toggle-sidebar"); await page.waitForTimeout(700); }
  if ((await state()).coach) { await page.click("#toggle-coach"); await page.waitForTimeout(700); }
  s = await state();
  ok(`${name}: starts with both panels closed`, !s.side && !s.coach, JSON.stringify(s));

  await swipe(4, y, 4, y + 160);
  ok(`${name}: a vertical swipe at the edge opens nothing`, JSON.stringify(await state()) === JSON.stringify({ side: false, coach: false }));
  await swipe(4, y, 160, y + 6);
  ok(`${name}: from the left edge opens the sidebar`, (await state()).side);
  await swipe(name === "phone" ? 200 : 180, y, name === "phone" ? 20 : 10, y);
  ok(`${name}: swiping it back closes the sidebar`, !(await state()).side);
  await swipe(width - 4, y, width - 170, y - 6);
  ok(`${name}: from the right edge opens the coach`, (await state()).coach);
  // Focus may land in the coach (so the keyboard can carry on from there), but a swipe draws no ring anywhere.
  ok(`${name}: and draws no focus ring`, await rings() === 0);
  await swipe(width - 200, y, width - 20, y);
  ok(`${name}: swiping it back closes the coach`, !(await state()).coach);
  ok(`${name}: and leaves no focus ring behind`, await rings() === 0);
  await context.close();
}
ok("no page errors", errors.length === 0, JSON.stringify(errors));
await browser.close();
process.exitCode = failed ? 1 : 0;
