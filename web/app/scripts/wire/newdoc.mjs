// New speech end to end: "Write or paste" opens a page that counts the words and names the language as the student types;
// the check shows the detected language with a way to change it, and a chosen language stays put while the script is
// edited; Save and open opens the speech in that language; Skip opens a blank speech, which takes the language of what is
// typed into it.
// Usage: node app/scripts/wire/newdoc.mjs [chromium|webkit]   (starts its own dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const { chromium, webkit } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
let failed = 0;
const ok = (name, pass, detail = "") => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${name}${detail === "" ? "" : "  " + JSON.stringify(detail)}`); };
const malay = "Selamat pagi semua guru dan rakan. Hari ini saya ingin bercerita tentang sekolah kita.";

await withApp(async base => {
  const browser = await engine.launch(launchOptions(engine));
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const openSheet = async () => {
    await page.goto(base + "#/home");
    await page.waitForSelector("#account", { timeout: 20000 }); await page.waitForTimeout(1000);
    await page.getByRole("button", { name: /New speech/ }).first().click(); await page.waitForTimeout(800);
  };

  await openSheet();
  await page.getByRole("button", { name: "Write or paste" }).click();
  await page.waitForTimeout(400);
  ok("an empty page offers Start blank", await page.getByRole("button", { name: "Start blank" }).count() === 1);
  await page.getByLabel("Your script").fill(malay);
  await page.waitForTimeout(300);
  const meta = await page.locator(".newdoc-meta").innerText();
  ok("as the student types, the page counts the words and names the language", /^14 words · Malay$/.test(meta.trim()), meta);
  ok("Start blank goes once there's something written", await page.getByRole("button", { name: "Start blank" }).count() === 0);

  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForSelector(".newdoc-language", { timeout: 5000 });
  const row = await page.locator(".newdoc-language").innerText();
  ok("the check names the detected language instead of asking", /Malay, detected from your script/.test(row.replace(/\s+/g, " ")), row);
  await page.getByRole("button", { name: "Change language" }).click();
  await page.locator(".newdoc-language-choice label", { hasText: "English" }).click();
  await page.getByLabel("Script").fill(malay + " Kami bina taman itu bersama-sama.");
  await page.waitForTimeout(200);
  const chosen = await page.locator(".newdoc-language-choice input:checked").evaluate(input => input.parentElement.textContent);
  ok("a language the student picked stays while they edit the script", chosen === "English", chosen);

  await page.getByRole("button", { name: "Save and open" }).click();
  await page.waitForSelector("#script p", { timeout: 10000 });
  await page.waitForTimeout(600);
  ok("Save and open opens the speech with the script in it", /Selamat pagi/.test(await page.locator("#script").innerText()));
  ok("in the language the student chose", await page.locator("#col").getAttribute("lang") === "en");

  await openSheet();
  await page.getByRole("button", { name: "Write or paste" }).click(); await page.waitForTimeout(400);
  await page.getByRole("button", { name: "Start blank" }).click();
  const skipped = await page.waitForFunction(() => /^#\/doc\//.test(location.hash), null, { timeout: 10000 }).then(() => true, () => false);
  await page.waitForTimeout(1200);
  ok("Skip opens a speech straight away", skipped);
  const blank = await page.evaluate(() => ({ empty: !!document.querySelector(".empty-note, .script-editor-field"), text: document.querySelector("#script")?.innerText.trim() ?? "" }));
  ok("the skipped speech is blank, ready to write in", blank.empty && !/Selamat/.test(blank.text), blank);
  const editing = await page.locator(".script-editor-field").count();
  if (!editing) await page.locator("#script").click();
  await page.waitForSelector(".script-editor-field", { timeout: 5000 });
  await page.locator(".script-editor-field").focus();
  await page.keyboard.type(malay, { delay: 5 });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(1500);
  ok("a blank speech takes the language of what is typed into it", await page.locator("#col").getAttribute("lang") === "ms", await page.locator("#col").getAttribute("lang"));

  await page.setViewportSize({ width: 390, height: 844 });
  await openSheet();
  await page.getByRole("button", { name: "Write or paste" }).click(); await page.waitForTimeout(400);
  await page.getByLabel("Your script").fill(Array.from({ length: 30 }, () => malay).join("\n\n"));
  await page.waitForTimeout(100);
  await page.evaluate(() => Promise.all(document.querySelector(".newdoc-sheet").getAnimations().map(animation => animation.finished)));
  const reach = await page.evaluate(() => { const r = [...document.querySelectorAll("button")].find(b => b.textContent === "Continue")?.getBoundingClientRect(); return r ? { top: Math.round(r.top), bottom: Math.round(r.bottom), screen: innerHeight } : null; });
  ok("after a long paste, Continue stays in view", !!reach && reach.top >= 0 && reach.bottom <= reach.screen, reach);
  await page.evaluate(() => { const scroller = document.querySelector(".newdoc-sheet .modal-sheet-scroll"); scroller.scrollTop = scroller.scrollHeight; });
  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForSelector(".newdoc-language", { timeout: 5000 }); await page.waitForTimeout(500);
  const top = await page.evaluate(() => ({ scrolled: document.querySelector(".newdoc-sheet .modal-sheet-scroll").scrollTop,
    heading: document.querySelector("#newdoc-heading").getBoundingClientRect().top >= document.querySelector(".newdoc-sheet .modal-sheet-scroll").getBoundingClientRect().top }));
  ok("after a long draft, the check opens at its heading", top.scrolled === 0 && top.heading, top);
  ok("no page errors", errors.length === 0, errors);
  await browser.close();
});
console.log(failed ? `${failed} failed` : "all passed");
process.exitCode = failed ? 1 : 0;
