// Home's notices stack: deleting a speech right after duplicating one shows the delete's Undo at once, next to the
// copy's notice, and each leaves on its own time.
import { createRequire } from "node:module";
import { launchOptions } from "../browsers.mjs";
const require = createRequire(new URL("../../../package.json", import.meta.url));
const { chromium, webkit } = require("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
const ok = (label, pass, detail = "") => console.log(`${pass ? "ok  " : "FAIL"} ${label}${detail ? "  " + detail : ""}`);
// Headless Chromium draws WebGL on the CPU by default, which stalls the page for seconds; use the GPU, as a browser does.
const browser = await engine.launch(launchOptions(engine));
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", e => errors.push(e.message));
const base = `http://127.0.0.1:${process.env.PORT ?? 5420}/`;
const toasts = () => page.$$eval(".dgn-toast", list => list.map(t => t.textContent.replace(/\s+/g, " ").trim()));
await page.goto(base + "#/home");
await page.getByRole("button", { name: "English sample" }).click();
await page.waitForSelector("#script p", { timeout: 15000 });
await page.goto(base + "#/home");
await page.waitForTimeout(1500);
const menu = async (index, item) => {
  await page.getByRole("button", { name: "More" }).nth(index).click();
  await page.waitForTimeout(300);
  await page.getByRole("menuitem", { name: item }).click();
};
await menu(0, /Duplicate/);
await page.waitForTimeout(800);
await menu(1, /Delete/);
await page.waitForTimeout(400);
const shown = await toasts();
ok("the delete's Undo shows at once", shown.some(t => /Undo/.test(t)), JSON.stringify(shown));
ok("next to the copy's notice", shown.some(t => /copy/i.test(t)), JSON.stringify(shown));
await page.getByRole("button", { name: "Undo" }).click();
// The copy's notice slides down under the pointer, and a notice under the pointer stays: move on, as a student would.
await page.mouse.move(700, 200);
await page.waitForTimeout(800);
ok("Undo puts the speech back", await page.getByRole("button", { name: "More" }).count() === 2);
await page.waitForTimeout(6000);
ok("the notices leave on their own", (await toasts()).length === 0, JSON.stringify(await toasts()));
ok("no page errors", errors.length === 0, JSON.stringify(errors));
await browser.close();
