// Workspace notices: a second notice never wipes an Undo that still has time (it moves up, still pressable), Undo goes
// back to the restored tab and then the notice goes, and notices rise above the update notice instead of hiding under it.
import { createRequire } from "node:module";
import { launchOptions } from "../browsers.mjs";
const require = createRequire(new URL("../../../package.json", import.meta.url));
const { chromium, webkit } = require("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
const ok = (label, pass, detail = "") => console.log(`${pass ? "ok  " : "FAIL"} ${label}${detail ? "  " + detail : ""}`);
const out = process.env.SHOTS ?? "";
const browser = await engine.launch(launchOptions(engine));
const page = await browser.newPage({ viewport: { width: Number(process.env.W ?? 1440), height: Number(process.env.H ?? 900) } });
const errors = [];
page.on("pageerror", e => errors.push(e.message));
await page.goto(`http://127.0.0.1:${process.env.PORT ?? 5420}/?demo`);
await page.waitForSelector("#script p", { timeout: 15000 });
await page.waitForTimeout(800);
const tabs = () => page.$$eval("#tabs .tab", list => list.map(t => t.textContent.trim()));
const notices = () => page.$$eval("#toast:not([hidden]), .toast-earlier", list => list.map(t => t.textContent.trim()));
const deleteTab = async name => {
  await page.locator("#tabs .tab", { hasText: name }).click(); await page.waitForTimeout(400);
  await page.click("#more"); await page.waitForTimeout(250); await page.click('#more-menu [data-act="delete"]');
  await page.waitForTimeout(700);
};
const [first, second, third] = await tabs();
await deleteTab(third);
ok("after a delete, the tab in its place has focus", await page.evaluate(() => !!document.activeElement?.matches("#tabs [aria-current=\"page\"]")),
  await page.evaluate(() => document.activeElement?.getAttribute("aria-label") || document.activeElement?.id || document.activeElement?.tagName));
await deleteTab(second);
const shown = await notices();
ok("both deletes keep their Undo", shown.length === 2 && shown.every(t => /Undo$/.test(t)), JSON.stringify(shown));
if (out) await page.screenshot({ path: `${out}/notices-two-${process.argv[2] ?? "chromium"}.png` });
await page.locator(".toast-earlier").getByRole("button", { name: "Undo" }).click();
await page.waitForTimeout(1500);
ok("the earlier Undo still works", (await tabs()).includes(third), JSON.stringify(await tabs()));
const currentTab = await page.$eval('#tabs .tab[aria-current="page"]', t => t.textContent.trim()).catch(() => "");
ok("and goes back to the restored tab", currentTab === third, currentTab);
// A notice with Undo stays 10 s (Toast.tsx noticeMs).
await page.waitForTimeout(10000);
ok("both notices leave on their own", (await notices()).length === 0, JSON.stringify(await notices()));

// Undo pressed with the pointer still on the notice: the notice goes rather than keep its old words, and focus
// doesn't drop to the page.
await deleteTab(third);
await page.locator("#toast").getByRole("button", { name: "Undo" }).click();
await page.waitForTimeout(1200);
const after = await page.evaluate(() => ({ notices: [...document.querySelectorAll("#toast:not([hidden]), .toast-earlier")].map(t => t.textContent.trim()),
  focus: document.activeElement === document.body ? "page" : document.activeElement?.id || document.activeElement?.className }));
ok("after Undo the notice goes, even with the pointer on it", after.notices.length === 0, JSON.stringify(after));
ok("and focus returns to the speech, not the page", after.focus !== "page", JSON.stringify(after));

// The update notice: workspace notices rise above it.
await page.evaluate(() => window.dispatchEvent(new CustomEvent("dgn:update-ready", { detail: { waiting: { state: "installed", addEventListener() {}, removeEventListener() {}, postMessage() {} } }, cancelable: true })));
await page.waitForTimeout(400);
await deleteTab(first);
const boxes = await page.evaluate(() => ({ update: document.querySelector(".update-notice")?.getBoundingClientRect().top, toast: document.querySelector("#toast")?.getBoundingClientRect().bottom }));
ok("a notice sits above the update notice, not under it", boxes.update !== undefined && boxes.toast !== undefined && boxes.toast <= boxes.update, JSON.stringify(boxes));
if (out) await page.screenshot({ path: `${out}/notices-update-${process.argv[2] ?? "chromium"}.png` });
ok("no page errors", errors.length === 0, JSON.stringify(errors));
await browser.close();
