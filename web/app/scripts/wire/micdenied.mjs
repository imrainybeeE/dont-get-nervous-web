// Rehearse on the real path in WebKit (no ?demo), where the browser recognises speech only online and Playwright
// refuses the microphone. The strip waits, without a running clock, while the online-speech question is open; the
// question can be answered either way; a refused microphone is reported as refused, never as silence; and a take that
// never started gives the script back as it was, not greyed out as if every word were still to be said.
// Usage: node app/scripts/wire/micdenied.mjs   (starts its own dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
const require = createRequire(new URL("../../../package.json", import.meta.url));
const { webkit } = require("playwright");
let failed = 0;
const ok = (label, pass, detail = "") => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${label}${detail ? "  " + detail : ""}`); };
await withApp(async base => {
const browser = await webkit.launch();
const errors = [];

async function openSample() {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(base + "#/home");
  await page.getByRole("button", { name: "English sample" }).click();
  await page.waitForSelector("#script p", { timeout: 15000 });
  await page.waitForTimeout(800);
  return { context, page };
}
const toastText = page => page.evaluate(() => { const t = document.querySelector("#toast"); return t && !t.hidden ? t.textContent : ""; });
const readingAgain = page => page.evaluate(() => ({ mode: document.querySelector("#col")?.dataset.mode, grey: document.querySelectorAll("#col .w.pending").length }));
const strip = page => page.evaluate(() => ({ word: document.querySelector("#listening .ls-word")?.textContent ?? "", time: document.querySelector("#listening .time")?.textContent ?? "" }));

// Allow: the microphone is refused, and the app says so.
{
  const { context, page } = await openSample();
  await page.click("#rehearse");
  await page.waitForTimeout(2600);
  const waiting = await strip(page);
  ok("the online-speech question is asked", /online/.test(await toastText(page)), await toastText(page));
  ok("the strip waits for the answer instead of listening", !/Listening/.test(waiting.word), JSON.stringify(waiting));
  ok("the clock doesn't run while the question is open", waiting.time === "0:00", JSON.stringify(waiting));
  ok("the question offers a way to say no", await page.locator("#toast").getByRole("button", { name: "Don't allow" }).count() === 1);
  await page.waitForTimeout(7000);
  ok("the question waits for an answer instead of timing out", /online/.test(await toastText(page)), await toastText(page));
  await page.locator("#toast").getByRole("button", { name: "Allow", exact: true }).click();
  await page.waitForTimeout(2500);
  const after = await toastText(page);
  ok("a refused microphone is reported as refused", /Microphone access was denied/.test(after), after);
  ok("and not as silence", !/Nothing was heard/.test(after), after);
  ok("it says where an iPad allows the microphone", /Settings › Apps › Safari › Microphone/.test(after), after);
  ok("it offers Try again", await page.locator("#toast").getByRole("button", { name: "Try again" }).count() === 1);
  ok("the take ends", await page.evaluate(() => document.querySelector("#app")?.dataset.mode) !== "rehearse");
  ok("the script is back to reading, not greyed out", (await readingAgain(page)).mode === "read", JSON.stringify(await readingAgain(page)));
  // Remembered: the next take goes straight to the microphone and is refused the same way.
  await page.waitForTimeout(3000);
  await page.click("#rehearse");
  await page.waitForTimeout(3000);
  const again = await toastText(page);
  ok("the next take is refused the same way, without asking again", /Microphone access was denied/.test(again), again);
  await context.close();
}

// Don't allow: nothing goes online, and the app says how to change it.
{
  const { context, page } = await openSample();
  await page.click("#rehearse");
  await page.waitForTimeout(2600);
  await page.locator("#toast").getByRole("button", { name: "Don't allow" }).click();
  await page.waitForTimeout(2000);
  const after = await toastText(page);
  ok("saying no ends the take and says where to change it", /settings/i.test(after) && !/Nothing was heard/.test(after), after);
  ok("the take ends after a no", await page.evaluate(() => document.querySelector("#app")?.dataset.mode) !== "rehearse");
  ok("and the script is back to reading after a no", (await readingAgain(page)).mode === "read", JSON.stringify(await readingAgain(page)));
  await page.locator("#toast").getByRole("button", { name: "Open settings" }).click();
  await page.waitForTimeout(1500);
  const landed = await page.evaluate(() => ({ hash: location.hash, focus: !!document.activeElement?.closest('[data-setting="speech"]') }));
  ok("Open settings lands on the speech setting, with focus on it", landed.hash === "#/settings/rehearsal/speech" && landed.focus, JSON.stringify(landed));
  await context.close();
}
ok("no page errors", errors.length === 0, JSON.stringify(errors));
await browser.close();
});
console.log(failed ? `${failed} failed` : "all passed");
process.exitCode = failed ? 1 : 0;
