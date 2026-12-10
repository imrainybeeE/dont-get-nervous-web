// Judge round with demo speech for the answer. AI=stub answers OpenRouter in the browser (a fake key, canned question and
// feedback); AI=real uses the key in KEY_FILE (read here, never printed). Without AI it checks the no-AI path.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { launchOptions } from "../browsers.mjs";
import { hasBuiltInKey } from "../builtInKey.mjs";
const require = createRequire(new URL("../../../package.json", import.meta.url));
const { chromium, webkit } = require("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
const out = process.env.SHOTS ?? "";
const name = process.argv[2] ?? "chromium";
const base = `http://127.0.0.1:${process.env.PORT ?? 5420}`;
const browser = await engine.launch(launchOptions(engine));
const page = await browser.newPage({ viewport: { width: Number(process.env.W ?? 1440), height: Number(process.env.H ?? 900) }, colorScheme: process.env.DARK ? "dark" : "light" });
const errors = [];
page.on("pageerror", e => errors.push(e.message));
page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
const ok = (label, pass, detail = "") => console.log(`${pass ? "ok  " : "FAIL"} ${label}${detail ? "  " + detail : ""}`);
const sheetText = () => page.evaluate(() => document.querySelector(".slab-sheet:not([hidden])")?.textContent?.replace(/\s+/g, " ").slice(0, 220) ?? "");
const openJudge = async () => {
  await page.click("#more"); await page.waitForTimeout(300);
  await page.getByRole("menuitem", { name: "Judge round" }).click(); await page.waitForTimeout(700);
};

await page.goto(`${base}/?demo`);
await page.waitForSelector("#script p", { timeout: 15000 });
const docHash = await page.evaluate(() => location.hash);

const stubReplies = [
  { question: "Why did you choose to start with a question about public speaking?", sentences: [2] },
  { coverage: "partial", strengths: "You named the problem clearly.", nextTime: "Say why it matters to the judges in one line.", sentences: [2, 3] },
];
let stubCalls = 0;
if (process.env.AI === "stub") {
  await page.route("https://openrouter.ai/**", route => {
    const reply = stubReplies[stubCalls++ % 2];
    route.fulfill({ status: 200, headers: { "content-type": "text/event-stream", "access-control-allow-origin": "*" },
      body: "data: " + JSON.stringify({ choices: [{ index: 0, delta: { content: JSON.stringify(reply) }, finish_reason: "stop" }] }) + "\n\ndata: [DONE]\n\n" });
  });
}
if (!process.env.AI) {
  await openJudge();
  ok("Judge opens", /Judge round/.test(await sheetText()));
  await page.getByRole("button", { name: "Ask me a question" }).click();
  await page.waitForSelector(".slab-sheet .sheet-error", { timeout: 8000 }).catch(() => {});
  // With the app's own key, AI that is off offers one tap (wire/builtin-ai.mjs covers it); without, AI settings.
  const builtIn = hasBuiltInKey(), action = builtIn ? "Turn on the free AI" : "Open AI settings";
  ok("with no AI the judge explains why", (builtIn ? /The AI is off on this device/ : /No AI service is turned on/).test(await sheetText()), await sheetText());
  if (out) await page.screenshot({ path: `${out}/judge-no-ai-${name}.png` });
  ok("it offers no Try again that can't help", await page.locator(".slab-sheet").getByRole("button", { name: "Try again" }).count() === 0);
  ok(`${action} is the main action`, await page.locator(".slab-sheet .sheet-primary", { hasText: action }).count() === 1);
  if (!builtIn) {
    await page.getByRole("button", { name: "Open AI settings" }).click(); await page.waitForTimeout(400);
    await page.waitForTimeout(600);
    const landed = await page.evaluate(() => ({ hash: location.hash, focus: document.activeElement?.closest("[data-setting]")?.getAttribute("data-setting") }));
    ok("Open AI settings lands on OpenRouter in the AI section, with focus there", landed.hash === "#/settings/ai/openrouter" && landed.focus === "openrouter", landed);
  }
} else {
  await page.goto(`${base}/?demo#/settings/ai`);
  await page.waitForTimeout(1200);
  const use = page.getByRole("switch", { name: /^OpenRouter/ });
  if (await use.getAttribute("aria-checked") !== "true") await use.click();
  await page.waitForTimeout(300); if (!await page.locator('[data-setting="openrouter"] details[open]').count()) await page.locator('[data-setting="openrouter"] summary').click();
  await page.getByLabel(/OpenRouter key/).fill(process.env.AI === "real" ? readFileSync(process.env.KEY_FILE, "utf8").trim() : "sk-or-v1-stand-in-key-for-checks");
  await page.getByRole("button", { name: "Save", exact: true }).first().click();
  await page.waitForFunction(() => document.querySelector('.settings-ai-status[data-ready="true"]'), null, { timeout: 8000 }).catch(() => {});
  ok("the key is saved and OpenRouter is ready", await page.locator('.settings-ai-status[data-ready="true"]').count() === 1);
  await page.goto(`${base}/?demo${docHash}`);
  await page.waitForSelector("#script p", { timeout: 15000 }); await page.waitForTimeout(800);
  await openJudge();
  await page.getByRole("button", { name: "Ask me a question" }).click();
  const phases = new Set();
  let text = "";
  for (let i = 0; i < 120; i++) {
    text = await sheetText();
    phases.add(await page.evaluate(() => document.querySelector(".judge-face-large")?.getAttribute("data-state") ?? ""));
    if (/Strong answer|Partly there|Missed it|Try again/.test(text) && !/Weighing/.test(text)) break;
    if (/I'm done/.test(await page.evaluate(() => document.querySelector(".slab-sheet-footer")?.textContent ?? "")) && i === 20 && out)
      await page.screenshot({ path: `${out}/judge-listening-${name}.png` });
    await page.waitForTimeout(500);
  }
  const question = await page.evaluate(() => document.querySelector(".judge-question")?.textContent ?? "");
  ok("the judge asked a question about the speech", question.length > 10, question);
  ok("the answer was heard and assessed", /Strong answer|Partly there|Missed it/.test(text), text);
  if (out) await page.screenshot({ path: `${out}/judge-feedback-${name}.png` });
  const show = page.locator(".judge-feedback .judge-quote").first();
  if (await show.count()) {
    await show.click(); await page.waitForTimeout(800);
    ok("Show closes the judge and marks the sentence", await page.evaluate(() => !!CSS.highlights?.get("shown-sentence")));
  }
  await openJudge();
  ok("reopening keeps the verdict", /Partly there|Strong answer|Missed it/.test(await sheetText()));
  await page.getByRole("button", { name: "Another question" }).click();
  await page.waitForFunction(() => /Partly there|Strong answer|Missed it/.test(document.querySelector(".judge-verdict")?.textContent ?? "") && !document.querySelector(".slab-sheet-footer")?.textContent?.includes("Stop"), null, { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(500);
  ok("after another question the first is listed under Earlier questions", (await page.locator(".slab-sheet:not([hidden]) h2", { hasText: "Earlier questions" }).count()) === 1 && (await page.locator(".judge-past").count()) >= 1);
  await page.keyboard.press("Escape"); await page.waitForTimeout(500);
}
ok("no page errors", errors.length === 0, JSON.stringify(errors));
await browser.close();
