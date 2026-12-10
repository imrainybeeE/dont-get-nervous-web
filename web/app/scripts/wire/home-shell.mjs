// Home's shell matches the workspace's: the account circle shows a person while signed out (never made-up
// initials) and opens Settings (the colour scheme lives there, not in the menu); the logo opens to "don't get nervous!"
// on hover and keyboard focus.
// Usage: node app/scripts/wire/home-shell.mjs [chromium|webkit]   (starts its own dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const require = createRequire(new URL("../../../package.json", import.meta.url));
const { chromium, webkit } = require("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
let failed = 0;
const ok = (label, pass, detail = "") => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${label}${detail ? "  " + detail : ""}`); };
const out = process.env.SHOTS ?? "";
await withApp(async base => {
const browser = await engine.launch(launchOptions(engine));
// The browser prefers dark, so "starts light" shows the app's own default, not the system's.
const page = await browser.newPage({ viewport: { width: Number(process.env.W ?? 1440), height: Number(process.env.H ?? 900) }, colorScheme: "dark" });
const errors = [];
page.on("pageerror", e => errors.push(e.message));
page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
await page.goto(base + "#/home");
await page.waitForSelector("#account", { timeout: 15000 });
await page.waitForTimeout(800);
const circle = await page.evaluate(() => ({ text: document.querySelector("#account")?.textContent?.trim(), icon: !!document.querySelector("#account svg") }));
ok("signed out, the circle shows a person, not initials", circle.text === "" && circle.icon, JSON.stringify(circle));
await page.click("#account");
await page.waitForTimeout(300);
const items = await page.$$eval("#account-menu [role^=menuitem]", list => list.map(i => i.textContent.trim()));
ok("it opens Settings, with no second colour-scheme switch", JSON.stringify(items) === JSON.stringify(["Settings"]), JSON.stringify(items));
ok("a new device starts light, even when the system is dark", await page.evaluate(() => document.documentElement.dataset.scheme) === "light");
if (out) await page.screenshot({ path: `${out}/home-account-${process.argv[2] ?? "chromium"}.png` });
await page.keyboard.press("Escape");
await page.waitForTimeout(600);
const after = await page.evaluate(() => ({ menu: !!document.querySelector("#account-menu"), expanded: document.querySelector("#account")?.getAttribute("aria-expanded"), focus: document.activeElement?.id }));
ok("Escape closes it and focus returns to the circle", !after.menu && after.expanded !== "true" && after.focus === "account", JSON.stringify(after));
await page.keyboard.press("ArrowDown");
await page.waitForTimeout(200);
ok("ArrowDown on the circle opens it at its first item", await page.evaluate(() => document.activeElement?.textContent?.trim()) === "Settings");
await page.keyboard.press("Enter");
await page.waitForTimeout(600);
ok("Settings opens Settings", /^#\/settings/.test(await page.evaluate(() => location.hash)));
await page.goto(base + "#/home");
await page.waitForSelector("#logo"); await page.waitForTimeout(800);
const opened = () => page.evaluate(() => Number(getComputedStyle(document.querySelector("#logo")).getPropertyValue("--logo") || 0));
const width = () => page.evaluate(() => document.querySelector("#logo").getBoundingClientRect().width);
const closedWidth = await width();
await page.hover("#logo");
await page.waitForTimeout(700);
ok("the logo opens on hover", await opened() > 0.9 && await width() > closedWidth * 2, `${closedWidth.toFixed(0)} → ${(await width()).toFixed(0)} px`);
if (out) await page.screenshot({ path: `${out}/home-logo-${process.argv[2] ?? "chromium"}.png` });
await page.mouse.move(700, 600);
await page.waitForTimeout(700);
ok("and closes when the pointer leaves", await opened() < 0.05);
await page.keyboard.press("Shift");
await page.focus("#logo");
await page.waitForTimeout(700);
ok("keyboard focus opens it too", await opened() > 0.9);
ok("no page errors", errors.length === 0, JSON.stringify(errors));
await browser.close();
});
console.log(failed ? `${failed} failed` : "all passed");
process.exitCode = failed ? 1 : 0;
