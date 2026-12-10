// Reordering tabs: mouse drag, Alt+Up/Down, and (Chromium) a touch long-press drag; each order survives a reload.
import { createRequire } from "node:module";
import { launchOptions } from "../browsers.mjs";
const require = createRequire(new URL("../../../package.json", import.meta.url));
const { chromium, webkit } = require("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
const browser = await engine.launch(launchOptions(engine));
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, hasTouch: true });
const page = await context.newPage();
const errors = [];
page.on("pageerror", e => errors.push(e.message));
page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
const ok = (label, pass, detail = "") => console.log(`${pass ? "ok  " : "FAIL"} ${label}${detail ? "  " + detail : ""}`);
const names = () => page.$$eval("#tabs .tab", tabs => tabs.map(t => t.textContent.trim()));
const current = () => page.$eval('#tabs .tab[aria-current="page"]', t => t.textContent.trim());
const centre = async name => { const box = await page.locator("#tabs .tab", { hasText: name }).boundingBox(); return { x: box.x + box.width / 2, y: box.y + box.height / 2, h: box.height }; };
const reload = async () => { await page.reload(); await page.waitForSelector("#tabs .tab"); await page.waitForTimeout(700); };

await page.goto(`http://127.0.0.1:${process.env.PORT ?? 5420}/?demo`);
await page.waitForSelector("#script p", { timeout: 15000 });
await page.waitForTimeout(800);
const start = await names();
ok("three demo tabs", start.length === 3, JSON.stringify(start));

// Mouse: drag the last tab to the top.
const last = await centre(start[2]), first = await centre(start[0]);
await page.mouse.move(last.x, last.y);
await page.mouse.down();
for (let i = 1; i <= 12; i++) await page.mouse.move(last.x, last.y + (first.y - last.y - 6) * i / 12);
await page.waitForTimeout(150);
const midDrag = await page.evaluate(() => document.querySelector("#tabs")?.hasAttribute("data-dragging"));
await page.mouse.up();
await page.waitForTimeout(500);
const afterMouse = await names();
ok("the list shows a drag in progress", midDrag === true);
ok("a mouse drag moves the tab", JSON.stringify(afterMouse) === JSON.stringify([start[2], start[0], start[1]]), JSON.stringify(afterMouse));
ok("the drag doesn't open the dragged tab", (await current()) === start[0], await current());
await reload();
ok("the new order survives a reload", JSON.stringify(await names()) === JSON.stringify(afterMouse));

// Keyboard: Alt+Down on the first tab.
await page.locator("#tabs .tab", { hasText: afterMouse[0] }).focus();
await page.keyboard.press("Alt+ArrowDown");
await page.waitForTimeout(400);
const afterKey = await names();
ok("Alt+Down moves the focused tab down", JSON.stringify(afterKey) === JSON.stringify([afterMouse[1], afterMouse[0], afterMouse[2]]), JSON.stringify(afterKey));
ok("focus stays on the moved tab", await page.evaluate(() => document.activeElement?.textContent?.trim()) === afterMouse[0]);
ok("the move is announced", /Moved/.test(await page.textContent("#announce") ?? ""), await page.textContent("#announce") ?? "");
await reload();
ok("the keyboard order survives a reload", JSON.stringify(await names()) === JSON.stringify(afterKey));

if (engine === chromium) {
  // Touch: hold, then drag the first tab below the last.
  const cdp = await context.newCDPSession(page);
  const from = await centre(afterKey[0]), to = await centre(afterKey[2]);
  const touch = (type, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: from.x, y }] });
  await touch("touchStart", from.y);
  await page.waitForTimeout(500);
  for (let i = 1; i <= 12; i++) await touch("touchMove", from.y + (to.y - from.y + 8) * i / 12);
  await touch("touchEnd", to.y);
  await page.waitForTimeout(500);
  const afterTouch = await names();
  ok("a long-press drag moves the tab on touch", JSON.stringify(afterTouch) === JSON.stringify([afterKey[1], afterKey[2], afterKey[0]]), JSON.stringify(afterTouch));
  // A quick swipe without the hold is not a drag.
  const swipeFrom = await centre(afterTouch[0]);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: swipeFrom.x, y: swipeFrom.y }] });
  for (let i = 1; i <= 6; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: swipeFrom.x, y: swipeFrom.y + i * 12 }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.waitForTimeout(400);
  ok("a quick swipe leaves the order alone", JSON.stringify(await names()) === JSON.stringify(afterTouch));
}
ok("no page errors", errors.length === 0, JSON.stringify(errors));
await browser.close();
