// The app's update notice, driven by fake service-worker registrations (a real release is release.mjs;
// registration itself is covered by app/test/csp-browser.test.ts). The notice steps aside while a take runs.
// Usage: node app/scripts/wire/update.mjs [chromium|webkit]   (starts its own dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const require = createRequire(new URL("../../../package.json", import.meta.url));
const { chromium, webkit } = require("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
const out = process.env.SHOTS ?? "";
const name = process.argv[2] ?? "chromium";
let failed = 0;
await withApp(async base => {
const browser = await engine.launch(launchOptions(engine));
const page = await browser.newPage({ viewport: { width: Number(process.env.W ?? 1440), height: Number(process.env.H ?? 900) }, colorScheme: process.env.DARK ? "dark" : "light" });
const errors = [];
page.on("pageerror", e => errors.push(e.message));
page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
page.on("dialog", d => { errors.push("native dialog: " + d.message()); void d.dismiss(); });
const ok = (label, pass, detail = "") => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${label}${detail ? "  " + detail : ""}`); };
const notice = () => page.evaluate(() => document.querySelector(".update-notice")?.textContent ?? null);
/** reply: what the waiting worker answers ("other" = another window is open; "silent" = it accepts). */
const announce = reply => page.evaluate(reply => {
  window.activations = 0;
  const waiting = { state: "installed", addEventListener() {}, removeEventListener() {},
    postMessage(message, [port]) { window.activations++; if (reply === "other") port.postMessage("DGN_OTHER_WINDOWS"); } };
  return window.dispatchEvent(new CustomEvent("dgn:update-ready", { detail: { waiting }, cancelable: true }));
}, reply);

await page.goto(base + "?demo");
await page.waitForSelector("#script p", { timeout: 15000 });
await page.waitForTimeout(800);
ok("no notice until an update is ready", (await notice()) === null);

const notCancelled = await announce("other");
await page.waitForTimeout(200);
ok("the app takes the update event (no fallback button)", notCancelled === false);
ok("the notice says a new version is ready", /new version/.test((await notice()) ?? ""), (await notice()) ?? "");
if (out) await page.screenshot({ path: `${out}/update-${name}.png` });
await page.getByRole("button", { name: "Update" }).click();
await page.waitForTimeout(900);
ok("another open window is explained in the notice", /other windows/.test((await notice()) ?? ""), (await notice()) ?? "");
await page.getByRole("button", { name: "Later" }).click();
await page.waitForTimeout(200);
ok("Later puts it away", (await notice()) === null);

await announce("silent");
await page.waitForTimeout(200);
await page.click("#rehearse");
await page.waitForTimeout(1500);
ok("the notice steps aside while a take runs", (await notice()) === null && await page.evaluate(() => window.activations) === 0, (await notice()) ?? "");
await announce("silent");
await page.waitForTimeout(300);
ok("an update that arrives during a take waits too", (await notice()) === null);
await page.keyboard.press("Escape");
await page.waitForTimeout(2500);
await page.keyboard.press("Escape"); await page.waitForTimeout(1600);
ok("after the take the notice offers the update again", /new version/.test((await notice()) ?? ""), (await notice()) ?? "");

// Typing in progress is saved before the update goes ahead.
await page.click("#script .script-read p");
await page.waitForSelector(".script-editor-field");
await page.keyboard.press("End");
await page.keyboard.type(" Updated line.");
await page.getByRole("button", { name: "Update" }).click();
await page.waitForTimeout(1200);
ok("the update went ahead after the take", await page.evaluate(() => window.activations) === 1);
// Saved into the script, or kept as a draft that reopens the editor if the reload beat the save: never lost.
await page.reload(); await page.waitForSelector("#script p, .script-editor-field"); await page.waitForTimeout(800);
ok("typing from just before the update was kept", /Updated line\./.test(await page.evaluate(() => document.querySelector(".script-editor-field")?.innerText ?? document.querySelector("#script").textContent)));
ok("no page errors or native dialogs", errors.length === 0, JSON.stringify(errors));
await browser.close();
});
console.log(failed ? `${failed} failed` : "all passed");
process.exitCode = failed ? 1 : 0;
