// Keyboard order in the workspace: Tab from the logo (which opens on keyboard focus) reaches the account circle.
import { createRequire } from "node:module";
import { launchOptions } from "../browsers.mjs";
const require = createRequire(new URL("../../../package.json", import.meta.url));
const { chromium, webkit } = require("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
const ok = (label, pass, detail = "") => console.log(`${pass ? "ok  " : "FAIL"} ${label}${detail ? "  " + detail : ""}`);
const browser = await engine.launch(launchOptions(engine));
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(`http://127.0.0.1:${process.env.PORT ?? 5420}/?demo`);
await page.waitForSelector("#script p", { timeout: 15000 });
await page.waitForTimeout(800);
await page.keyboard.press("Shift");
await page.focus("#logo");
await page.waitForTimeout(500);
// Safari moves Tab between fields only; Option+Tab reaches every control.
const tab = engine === webkit ? "Alt+Tab" : "Tab";
await page.keyboard.press(tab);
await page.waitForTimeout(400);
const active = await page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName);
ok("Tab from the logo reaches the account circle", active === "account", active);
await page.keyboard.press(`Shift+${tab}`);
await page.waitForTimeout(400);
ok("and Shift+Tab goes back to the logo", await page.evaluate(() => document.activeElement?.id) === "logo");
await browser.close();
