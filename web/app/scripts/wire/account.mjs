// The account circle in the workspace: a person icon while signed out (never someone's initials), a menu with Settings
// (the colour scheme lives there, not in the menu), and no sign-in offer in a copy of the app without Drive sync set up.
// Usage: node app/scripts/wire/account.mjs [chromium|webkit]   (starts its own dev server)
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
const page = await browser.newPage({ viewport: { width: Number(process.env.W ?? 1440), height: Number(process.env.H ?? 900) }, colorScheme: "light" });
const errors = [];
page.on("pageerror", e => errors.push(e.message));
page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
await page.goto(base + "?demo");
await page.waitForSelector("#script p", { timeout: 15000 });
await page.waitForTimeout(800);
if (Number(process.env.W ?? 1440) <= 700) { await page.click("#toggle-sidebar"); await page.waitForTimeout(700); }
const circle = await page.evaluate(() => ({ text: document.querySelector("#account")?.textContent?.trim(), icon: !!document.querySelector("#account svg") }));
ok("signed out, the circle shows a person, not initials", circle.text === "" && circle.icon, JSON.stringify(circle));
await page.click("#account");
await page.waitForTimeout(600);
const items = await page.$$eval("#account-menu [role^=menuitem]", list => list.map(i => i.textContent.trim()));
ok("the menu has Settings, with no second colour-scheme switch", JSON.stringify(items) === JSON.stringify(["Settings"]), JSON.stringify(items));
ok("without Drive sync set up it doesn't offer to sign in", !items.some(i => /Sign in/.test(i)));
if (out) await page.screenshot({ path: `${out}/account-menu-${process.argv[2] ?? "chromium"}.png` });
await page.keyboard.press("ArrowDown");
await page.keyboard.press("Escape");
await page.waitForTimeout(1200);
ok("Escape closes it", await page.evaluate(() => { const m = document.querySelector("#account-menu"); return m.hidden || m.inert; }), await page.evaluate(() => JSON.stringify({ hidden: document.querySelector("#account-menu").hidden, inert: document.querySelector("#account-menu").inert, active: document.activeElement?.id || document.activeElement?.tagName })));
await page.click("#account"); await page.waitForTimeout(500);
await page.getByRole("menuitem", { name: "Settings" }).click();
await page.waitForTimeout(800);
ok("Settings opens Settings", /^#\/settings/.test(await page.evaluate(() => location.hash)));
ok("no page errors", errors.length === 0, JSON.stringify(errors));
await browser.close();
});
console.log(failed ? `${failed} failed` : "all passed");
process.exitCode = failed ? 1 : 0;
