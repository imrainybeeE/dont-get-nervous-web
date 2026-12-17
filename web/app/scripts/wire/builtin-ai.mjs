// The app's built-in AI (VITE_CLAUDE_PROXY in app/.env.local), against a stand-in for its Claude proxy: on a fresh
// device the coach asks once to turn on the free AI, one tap answers the waiting message through the proxy with no key
// in the browser, Settings says no key is needed, and the judge offers the same tap.
// Usage: node app/scripts/wire/builtin-ai.mjs [chromium|webkit]   (starts its own dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { claudeReply, hasBuiltInAI, proxyRoute } from "../builtInAI.mjs";
import { launchOptions } from "../browsers.mjs";
const { chromium, webkit } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
let failed = 0;
const ok = (name, pass, detail = "") => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${name}${detail === "" ? "" : "  " + JSON.stringify(detail)}`); };

if (!hasBuiltInAI()) { console.log("skipped: no VITE_CLAUDE_PROXY in app/.env.local"); process.exit(0); }

await withApp(async base => {
  const browser = await engine.launch(launchOptions(engine));
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const seen = [];
  const elsewhere = [];
  page.on("request", request => { if (/openrouter\.ai|anthropic\.com|googleapis\.com\/v1beta/.test(request.url())) elsewhere.push(request.url()); });
  await page.route(proxyRoute, async route => {
    seen.push({ key: route.request().headers()["x-api-key"] ?? null, model: route.request().postDataJSON().model });
    await route.fulfill(claudeReply("Start with a question."));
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
  ok("the request went to the proxy, with no key in it", seen.length > 0 && seen.every(s => s.key === null && s.model === "claude-haiku-5-5"), seen);
  ok("nothing went to an AI service directly", elsewhere.length === 0, elsewhere);

  await page.goto(base + "?demo#/settings/ai");
  await page.waitForSelector('[data-setting="mode"]', { timeout: 15000 });
  const chosen = await page.evaluate(() => document.querySelector('[data-setting="mode"] input:checked')?.closest("label")?.innerText.replace(/\s+/g, " ") ?? "");
  ok("Settings shows the free AI chosen, with no key needed", /^Free AI .*No key needed/.test(chosen), chosen);
  ok("and no key field until the student picks their own key", await page.getByLabel("Your key").count() === 0);

  // A second fresh device: the judge offers the same one tap.
  const judgePage = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await judgePage.route(proxyRoute, route => route.fulfill(claudeReply('{"question":"Why plastic bottles?","focus":["S2"]}')));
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
