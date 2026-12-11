// The coach with a saved key, against a stand-in for OpenRouter (a fake key; replies canned at the network edge): the
// buddy thinks while it waits, a proposed edit leaves the script alone until the student picks "Use this", Undo puts
// their words back, "Keep mine" changes nothing, and a refused key or too many requests say what to do.
import { createRequire } from "node:module";
import { launchOptions } from "../browsers.mjs";
const require = createRequire(new URL("../../../package.json", import.meta.url));
const { chromium, webkit } = require("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
const base = `http://127.0.0.1:${process.env.PORT ?? 5420}`;
const browser = await engine.launch(launchOptions(engine));
const page = await browser.newPage({ viewport: { width: Number(process.env.W ?? 1440), height: Number(process.env.H ?? 900) }, colorScheme: process.env.DARK ? "dark" : "light" });
const shot = name => process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/coach-${name}-${process.argv[2] ?? "chromium"}-${process.env.W ?? 1440}${process.env.DARK ? "-dark" : ""}.png` }) : undefined;
const errors = [];
page.on("pageerror", e => errors.push(e.message));
page.on("console", m => { if (m.type() === "error" && !/status of (401|429)/.test(m.text())) errors.push(m.text()); });
let fails = 0;
const ok = (label, pass, detail = "") => { if (!pass) fails++; console.log(`${pass ? "ok  " : "FAIL"} ${label}${detail ? "  " + detail : ""}`); };

const cors = { "access-control-allow-origin": "*" };
const stream = chunks => ({ status: 200, headers: { "content-type": "text/event-stream", ...cors },
  body: chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n" });
const text = (words) => stream([...words.map(word => ({ choices: [{ index: 0, delta: { content: word }, finish_reason: null }] })),
  { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }]);
const propose = (original, replacement, reason) => {
  const args = JSON.stringify({ original, replacement, reason }), cut = Math.floor(args.length / 2);
  return stream([
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "propose_script_edit", arguments: args.slice(0, cut) } }] }, finish_reason: null }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(cut) } }] }, finish_reason: "tool_calls" }] },
  ]);
};
const failure = (status, message) => ({ status, headers: { "content-type": "application/json", ...cors }, body: JSON.stringify({ error: { code: status, message } }) });
const replies = [];
let hold = 0, always;
await page.route("https://openrouter.ai/**", async route => {
  if (route.request().method() !== "POST") return route.fulfill({ status: 204, headers: { ...cors, "access-control-allow-headers": "*" } });
  const reply = always ?? replies.shift() ?? failure(500, "No reply planned");
  if (hold) await new Promise(resolve => setTimeout(resolve, hold));
  await route.fulfill(reply);
});

await page.goto(`${base}/?demo`);
await page.waitForSelector("#script p", { timeout: 15000 });
const doc = await page.evaluate(() => location.hash);
await page.goto(`${base}/?demo#/settings/ai`);
await page.waitForTimeout(1200);
const use = page.getByRole("switch", { name: /^OpenRouter/ });
if (await use.getAttribute("aria-checked") !== "true") await use.click();
await page.waitForTimeout(300); if (!await page.locator('[data-setting="openrouter"] details[open]').count()) await page.locator('[data-setting="openrouter"] summary').click();
await page.getByLabel(/OpenRouter key/).fill("sk-or-v1-stand-in-key-for-checks");
await page.getByRole("button", { name: "Save", exact: true }).first().click();
const ready = await page.waitForFunction(() => document.querySelector('.settings-ai-status[data-ready="true"]'), null, { timeout: 8000 }).then(() => true, () => false);
ok("the key is saved and OpenRouter is ready", ready);
await page.goto(`${base}/?demo${doc}`);
await page.waitForSelector("#script p", { timeout: 15000 });
await page.waitForTimeout(800);

const firstLine = () => page.evaluate(() => document.querySelector("#script p")?.textContent?.trim() ?? "");
const opening = await firstLine();
const original = opening.split(/(?<=\.)\s/)[0];
const thread = () => page.evaluate(() => [...document.querySelectorAll("#thread > :not([hidden])")].map(e => e.textContent.trim()).join(" | "));
const send = async message => {
  if (await page.evaluate(() => !!document.querySelector("#composer input")?.closest("[inert]"))) { await page.click("#toggle-coach"); await page.waitForTimeout(700); }
  await page.fill("#composer input", message); await page.press("#composer input", "Enter");
};

replies.push(propose(original, "Good morning, everyone.", "A greeting for the whole room."), text(["I suggested ", "a warmer ", "greeting."]));
hold = 1200;
await send("Make my greeting warmer");
await page.waitForTimeout(500);
const waiting = await page.evaluate(() => ({ buddy: document.querySelector("#coach-buddy")?.dataset.state ?? document.querySelector("#coach-buddy [data-state]")?.getAttribute("data-state") ?? "", thinking: !document.querySelector(".coach-thinking")?.hidden }));
ok("the coach shows it is thinking while the AI works", waiting.thinking || /thinking/.test(waiting.buddy), JSON.stringify(waiting));
hold = 0;
const proposed = await page.waitForSelector(".coach-proposal", { timeout: 10000 }).then(() => true, () => false);
ok("the proposal appears with the old and new words", proposed && await page.locator(".coach-proposal del").textContent() === original
  && await page.locator(".coach-proposal ins").textContent() === "Good morning, everyone.", await thread());
await page.waitForFunction(() => /a warmer greeting/.test(document.querySelector("#thread")?.textContent ?? ""), null, { timeout: 8000 }).catch(() => {});
ok("the coach's reply is in the conversation", /I suggested a warmer greeting\./.test(await thread()), await thread());
ok("the script is unchanged until the student decides", await firstLine() === opening);
await shot("proposal");

await page.locator(".coach-proposal").getByRole("button", { name: "Use this" }).click();
await page.waitForFunction(() => /Good morning, everyone\./.test(document.querySelector("#script p")?.textContent ?? ""), null, { timeout: 5000 }).catch(() => {});
ok("Use this puts the new words in the script", (await firstLine()).startsWith("Good morning, everyone."), await firstLine());
ok("the proposal is gone once decided", await page.locator(".coach-proposal").count() === 0);
const undo = page.locator("#toast").getByRole("button", { name: "Undo" });
await page.waitForTimeout(400);
await shot("used");
const overlap = await page.evaluate(() => {
  const a = document.querySelector("#toast:not([hidden])")?.getBoundingClientRect(), b = document.querySelector("#composer")?.getBoundingClientRect();
  return a && b ? Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)) : -1;
});
ok("the notice leaves the message box in view", overlap === 0, `${overlap} px² overlap`);
ok("a notice offers Undo", await undo.count() === 1, await page.evaluate(() => document.querySelector("#toast:not([hidden])")?.textContent ?? "no notice"));
if (await undo.count()) {
  await undo.click();
  await page.waitForFunction(o => document.querySelector("#script p")?.textContent?.trim() === o, opening, { timeout: 5000 }).catch(() => {});
  ok("Undo puts the student's words back", await firstLine() === opening, await firstLine());
  await page.waitForSelector(".coach-proposal", { timeout: 5000 }).catch(() => {});
  ok("and offers the edit again", await page.locator(".coach-proposal").count() === 1);
  replies.push(text(["End ", "on your ", "call to action."]));
  await send("What about the ending?");
  await page.waitForFunction(() => /call to action/.test(document.querySelector("#thread")?.textContent ?? ""), null, { timeout: 8000 }).catch(() => {});
  const order = await page.evaluate(() => [...document.querySelectorAll("#thread .said-me, #thread .coach-proposal")].map(el => el.classList.contains("coach-proposal") ? "edit" : el.textContent));
  ok("an earlier offer stays with its answer, above later questions", order.includes("edit") && order.indexOf("edit") < order.indexOf("What about the ending?"), order);
  await page.locator(".coach-proposal").getByRole("button", { name: "Keep mine" }).focus();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(500);
  const after = await page.evaluate(() => ({ inCoach: !!document.activeElement?.closest("#coach"), on: document.activeElement?.id || document.activeElement?.getAttribute("aria-label") || document.activeElement?.textContent?.slice(0, 40) }));
  ok("after Keep mine by keyboard, focus stays in the coach", after.inCoach, JSON.stringify(after));
}
await page.reload();
await page.waitForSelector("#script p", { timeout: 15000 });
await page.waitForTimeout(800);
ok("the script after reload is what the student chose", await firstLine() === opening, await firstLine());
ok("the conversation is kept through a reload", /Make my greeting warmer/.test(await thread()) && /a warmer greeting/.test(await thread()), await thread());

// The model offers the same edit twice in one answer: it shows once, and Keep mine sets both aside.
replies.push(propose(original, "Hello, judges.", "Shorter."), propose(original, "Hello, judges.", "Shorter."), text(["Up to you."]));
await send("Shorter?");
await page.waitForSelector(".coach-proposal", { timeout: 10000 }).catch(() => {});
await page.waitForFunction(() => /Up to you\./.test(document.querySelector("#thread")?.textContent ?? ""), null, { timeout: 8000 }).catch(() => {});
ok("an edit offered twice shows once", await page.locator(".coach-proposal").count() === 1, await page.locator(".coach-proposal").count());
await page.locator(".coach-proposal").getByRole("button", { name: "Keep mine" }).click();
await page.waitForTimeout(600);
ok("Keep mine leaves the script as it was", await firstLine() === opening && await page.locator(".coach-proposal").count() === 0, await firstLine());
// Keep mine is no one-way door: its notice offers Undo, which brings the coach's edit back to the conversation.
ok("Keep mine says so and offers Undo", /Kept your words/.test(await page.evaluate(() => document.querySelector("#toast:not([hidden])")?.textContent ?? "")) && await undo.count() === 1,
  await page.evaluate(() => document.querySelector("#toast:not([hidden])")?.textContent ?? "no notice"));
await undo.click(); await page.waitForTimeout(800);
ok("and Undo offers the edit again", await page.locator(".coach-proposal").count() === 1);
await page.locator(".coach-proposal").getByRole("button", { name: "Keep mine" }).click();
await page.waitForTimeout(600);

replies.push(failure(401, "No auth credentials found"));
await send("One more thing");
await page.waitForSelector(".coach-error", { timeout: 8000 }).catch(() => {});
const refused = await page.evaluate(() => document.querySelector(".coach-error")?.textContent ?? "");
ok("a refused key says so and points to AI settings", /couldn't sign in.*check it in AI settings|didn't accept the access key/.test(refused) && await page.locator(".coach-error").getByRole("button", { name: "Open AI settings" }).count() === 1, refused);

// The transport retries a rate limit twice on its own (about 3 s) before telling the student.
always = failure(429, "Rate limit exceeded");
await send("And again");
await page.waitForFunction(() => /too many requests/.test(document.querySelector(".coach-error")?.textContent ?? ""), null, { timeout: 15000 }).catch(() => {});
always = undefined;
const limited = await page.evaluate(() => document.querySelector(".coach-error")?.textContent ?? "");
ok("too many requests says to wait and offers Try again", /too many requests/.test(limited) && await page.locator(".coach-error").getByRole("button", { name: "Try again" }).count() === 1, limited);
replies.push(text(["Here ", "you go."]));
await page.locator(".coach-error").getByRole("button", { name: "Try again" }).click();
await page.waitForFunction(() => /Here you go\./.test(document.querySelector("#thread")?.textContent ?? ""), null, { timeout: 8000 }).catch(() => {});
ok("Try again gets the answer and clears the error", /Here you go\./.test(await thread()) && await page.locator(".coach-error").count() === 0, await thread());
ok("Try again doesn't repeat the student's message", (await thread()).split(" | ").filter(line => line === "And again").length === 1, await thread());
// A reply that offers a drill and an edit, then can't finish (rate limited): using the edit leaves the drill offer and
// the error with its Try again, instead of "no reply yet".
const drillOffer = stream([{ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_drill", type: "function", function: { name: "suggest_drill",
  arguments: JSON.stringify({ start_sentence: 1, end_sentence: 1, reason: "This line slipped." }) } }] }, finish_reason: "tool_calls" }] }]);
const opening2 = (await firstLine()).split(/(?<=\.)\s/)[0];
replies.push(drillOffer, propose(opening2, "Hello to the whole room.", "Greets everyone."));
let limitedAfter = false;
await page.route("https://openrouter.ai/**", async route => {
  if (route.request().method() !== "POST" || replies.length || !limitedAfter) return route.fallback();
  await route.fulfill(failure(429, "Rate limit exceeded"));
});
limitedAfter = true;
await send("Help me with the opening");
await page.waitForFunction(() => /too many requests/.test(document.querySelector(".coach-error")?.textContent ?? ""), null, { timeout: 20000 }).catch(() => {});
ok("the drill and the edit are offered above the error", await page.getByRole("button", { name: "Drill this" }).count() === 1 && await page.locator(".coach-proposal").getByRole("button", { name: "Use this" }).count() === 1, await thread());
await page.locator(".coach-proposal").getByRole("button", { name: "Use this" }).click();
await page.waitForTimeout(1200);
limitedAfter = false;
ok("using the edit keeps the error and its Try again", /too many requests/.test(await thread()) && await page.locator(".coach-error").getByRole("button", { name: "Try again" }).count() === 1, await thread());
ok("and doesn't say the message has no reply yet", !/has no reply yet/.test(await thread()), await thread());
ok("and the drill offer stays", await page.getByRole("button", { name: "Drill this" }).count() === 1, await thread());
ok("no page errors", errors.length === 0, JSON.stringify(errors));
await browser.close();
process.exit(fails ? 1 : 0);
