// The app's built-in AI key (VITE_OPENROUTER_KEY in app/.env.local), against a stand-in for OpenRouter: on a fresh device
// the coach asks once to turn on the free AI, one tap answers the waiting message with the built-in key and the backup
// models, Settings says no key is needed, and the judge offers the same tap. The key itself is never printed.
// Usage: node app/scripts/wire/builtin-ai.mjs [chromium|webkit]   (starts its own dev server)
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const { chromium, webkit } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
let failed = 0;
const ok = (name, pass, detail = "") => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${name}${detail === "" ? "" : "  " + JSON.stringify(detail)}`); };

let builtIn;
try { builtIn = /^VITE_OPENROUTER_KEY=(.+)$/m.exec(readFileSync(new URL("../../.env.local", import.meta.url), "utf8"))?.[1]?.trim(); } catch {}
if (!builtIn) { console.log("skipped: no VITE_OPENROUTER_KEY in app/.env.local"); process.exit(0); }

const cors = { "access-control-allow-origin": "*" };
const reply = words => ({ status: 200, headers: { "content-type": "text/event-stream", ...cors },
  body: [...words.map(w => ({ choices: [{ index: 0, delta: { content: w }, finish_reason: null }] })), { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }]
    .map(c => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n" });

await withApp(async base => {
  const browser = await engine.launch(launchOptions(engine));
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const seen = [];
  await page.route("https://openrouter.ai/**", async route => {
    if (route.request().method() !== "POST") return route.fulfill({ status: 204, headers: { ...cors, "access-control-allow-headers": "*" } });
    const body = route.request().postDataJSON();
    seen.push({ builtIn: route.request().headers().authorization === `Bearer ${builtIn}`, models: body.models, model: body.model });
    await route.fulfill(reply(["Start ", "with a ", "question."]));
  });
  await page.goto(base + "?demo");
  await page.waitForSelector("#script p", { timeout: 20000 });
  await page.waitForTimeout(1000);
  const thread = () => page.evaluate(() => document.querySelector("#coach")?.innerText.replace(/\s+/g, " ") ?? "");

  await page.fill("#composer input", "How should I open?");
  await page.press("#composer input", "Enter");
  const asked = await page.getByRole("button", { name: "Turn on the free AI" }).waitFor({ timeout: 8000 }).then(() => true, () => false);
  ok("a fresh device asks once to turn on the free AI", asked && /off on this device/.test(await thread()), (await thread()).slice(0, 200));
  ok("nothing was sent before the student agreed", seen.length === 0, seen);
  ok("AI that is off isn't shown as something going wrong", !/Something went wrong/.test(await thread()));
  await page.getByRole("button", { name: "Turn on the free AI" }).click();
  await page.waitForFunction(() => /Start with a question\./.test(document.querySelector("#thread")?.textContent ?? ""), null, { timeout: 10000 }).catch(() => {});
  ok("one tap answers the waiting message", /Start with a question\./.test(await thread()) && !/How should I open\?.*How should I open\?/.test(await thread()), (await thread()).slice(0, 200));
  ok("the request used the built-in key", seen.length > 0 && seen.every(s => s.builtIn), seen.map(s => s.builtIn));
  ok("the request names the chosen model and its backups", JSON.stringify(seen[0]?.models) === JSON.stringify(["nvidia/nemotron-3.5-super-vl:free", "nvidia/nemotron-3-ultra-550b-a55b:free", "openrouter/free"]), seen[0]);

  await page.goto(base + "?demo#/settings/ai");
  await page.waitForTimeout(1500);
  // The model and the optional key sit in the row's details.
  await page.locator('[data-setting="openrouter"] summary').click();
  await page.waitForTimeout(300);
  const card = await page.evaluate(() => document.querySelector(".settings-ai-card")?.innerText.replace(/\s+/g, " ") ?? "");
  ok("Settings says the free AI needs no key", /Ready\. It's free, and no key is needed\./.test(card), card.slice(0, 200));
  ok("the student's own key is optional", await page.getByLabel("Your own OpenRouter key (optional)").count() === 1);
  ok("the model is chosen by name, not ID", /Nemotron 3\.5 Super/.test(card) && !/nvidia\//.test(card), card.slice(0, 300));

  // A second fresh device: the judge offers the same one tap.
  const judgePage = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await judgePage.route("https://openrouter.ai/**", route => route.request().method() === "POST"
    ? route.fulfill(reply(["{\"question\":\"Why plastic bottles?\",\"focus\":[\"S2\"]}"])) : route.fulfill({ status: 204, headers: cors }));
  await judgePage.goto(base + "?demo");
  await judgePage.waitForSelector("#script p", { timeout: 20000 });
  await judgePage.waitForTimeout(800);
  await judgePage.click("#more"); await judgePage.waitForTimeout(300);
  await judgePage.getByRole("menuitem", { name: "Judge round" }).click();
  await judgePage.waitForTimeout(1200);
  const start = judgePage.getByRole("button", { name: "Ask me a question" });
  if (await start.count()) { await start.first().click(); await judgePage.waitForTimeout(1500); }
  if (process.env.SHOTS) await judgePage.screenshot({ path: `${process.env.SHOTS}/judge-off.png` });
  const judgeOffers = await judgePage.getByRole("button", { name: "Turn on the free AI" }).count();
  const judgeRetry = await judgePage.locator(".slab-sheet").getByRole("button", { name: "Try again" }).count();
  ok("the judge offers the same one tap, and no Try again that can't help", judgeOffers === 1 && judgeRetry === 0, { judgeOffers, judgeRetry });
  await browser.close();
});
console.log(failed ? `${failed} failed` : "all passed");
process.exitCode = failed ? 1 : 0;
