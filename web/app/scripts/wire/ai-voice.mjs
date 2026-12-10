// How the coach and the judge talk to students: Markdown renders, sentence labels become the sentences' own words, a
// drill the coach offers opens Drill on that part, turning on the free AI is an offer rather than an error, a slow free AI says so, a dropped connection isn't blamed on the AI, Undo brings a coach's edit back, the Home coach
// sheet gets out of the way of Settings, and the judge sheet fits its content. OpenRouter is a stand-in.
// Usage: node app/scripts/wire/ai-voice.mjs [chromium|webkit]   (starts its own dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
import { hasBuiltInKey } from "../builtInKey.mjs";
const { chromium, webkit } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
const shots = process.env.SHOTS ?? "";
let failed = 0;
const ok = (name, pass, detail = "") => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${name}${detail === "" ? "" : "  " + JSON.stringify(detail)}`); };
const builtIn = hasBuiltInKey();

const cors = { "access-control-allow-origin": "*" };
const stream = (chunks, done = true) => ({ status: 200, headers: { "content-type": "text/event-stream", ...cors },
  body: chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join("") + (done ? "data: [DONE]\n\n" : "") });
const say = (text, finish = "stop") => stream([{ choices: [{ index: 0, delta: { content: text }, finish_reason: finish }] }]);
const drill = (start_sentence, end_sentence, reason) => stream([{ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_drill",
  function: { name: "suggest_drill", arguments: JSON.stringify({ start_sentence, end_sentence, reason }) } }] }, finish_reason: "tool_calls" }] }]);
const propose = (original, replacement, reason) => stream([{ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_1",
  function: { name: "propose_script_edit", arguments: JSON.stringify({ original, replacement, reason }) } }] }, finish_reason: "tool_calls" }] }]);

await withApp(async base => {
  const browser = await engine.launch(launchOptions(engine));
  const contexts = [];
  /** A section that throws counts as one failure; the next section still runs. */
  const section = async run => {
    try { await run(); }
    catch (error) { ok("the section ran to the end", false, String(error?.message ?? error).split("\n")[0]); }
    finally { for (const context of contexts.splice(0)) await context.close().catch(() => {}); }
  };
  /** A page whose OpenRouter requests go to `answer(request number, route)`; the free AI is on unless `freeAI` is false. */
  const open = async (viewport, answer, { freeAI = true, hash = "" } = {}) => {
    const context = await browser.newContext({ viewport });
    contexts.push(context);
    const page = await context.newPage();
    const errors = [];
    let calls = 0;
    page.on("pageerror", e => errors.push(e.message));
    if (freeAI) await page.addInitScript(() => { if (!localStorage.getItem("dgn.allowedProviders")) localStorage.setItem("dgn.allowedProviders", '["openRouter"]'); });
    await page.route("https://openrouter.ai/**", async route => {
      if (route.request().method() !== "POST") return route.fulfill({ status: 204, headers: { ...cors, "access-control-allow-headers": "*" } });
      await answer(++calls, route, context);
    });
    if (freeAI && !builtIn) {
      // Without the app's own key, a stand-in key saved in Settings stands for it.
      await page.goto(base + "?demo#/settings/ai"); await page.waitForTimeout(1200);
      const use = page.getByRole("switch", { name: /^OpenRouter/ });
      if (await use.getAttribute("aria-checked") !== "true") await use.click();
      await page.waitForTimeout(300); if (!await page.locator('[data-setting="openrouter"] details[open]').count()) await page.locator('[data-setting="openrouter"] summary').click();
      await page.getByLabel(/OpenRouter key/).fill("sk-or-v1-stand-in-key-for-checks");
      await page.getByRole("button", { name: "Save", exact: true }).first().click();
      await page.waitForSelector('.settings-ai-status[data-ready="true"]', { timeout: 8000 }).catch(() => {});
    }
    await page.goto(base + hash);
    return { page, context, errors };
  };
  const workspace = async (viewport, answer) => {
    const opened = await open(viewport, answer, { hash: "?demo" });
    await opened.page.waitForSelector("#script p", { timeout: 20000 }); await opened.page.waitForTimeout(800);
    if (await opened.page.locator("#coach[inert]").count()) { await opened.page.click("#toggle-coach"); await opened.page.waitForTimeout(700); }
    return opened;
  };
  const ask = async (page, text) => { await page.fill("#composer input", text); await page.press("#composer input", "Enter"); };
  const coachText = page => page.locator("#thread").innerText();

  // The workspace coach: Markdown, sentence labels, the controls it may name, Undo, and the announcement.
  await section(async () => {
    const { page, errors } = await workspace({ width: 1440, height: 900 }, async (call, route) => {
      if (call === 1) return route.fulfill(say("**Practise S1→S2** twice.\n\n- Say *slowly*\n- Then S3"));
      if (call === 2) return route.fulfill(propose("Good morning, judges.", "Good morning, everyone.", "Greets the whole room, as S1 should."));
      return route.fulfill(say("Here is one idea."));
    });
    await ask(page, "What should I practise?");
    await page.waitForSelector("#thread .said-coach li", { timeout: 10000 }).catch(() => {});
    const reply = await page.evaluate(() => {
      const coach = [...document.querySelectorAll("#thread .said-coach")].at(-1);
      return { text: coach?.textContent ?? "", bold: coach?.querySelector("b")?.textContent ?? "", items: coach?.querySelectorAll("li").length ?? 0, italic: !!coach?.querySelector("i") };
    });
    ok("a coach reply shows bold, italic and a list instead of stars and dashes", reply.bold.startsWith("Practise") && reply.italic && reply.items === 2 && !reply.text.includes("*"), reply);
    ok("sentence labels become the sentences' opening words", !/\bS\d/.test(reply.text) && reply.text.includes("“Good morning, judges.” to “Today I want to tell you…”"), reply.text);
    const announce = await page.evaluate(() => document.querySelector("#announce")?.textContent ?? "");
    ok("the announcement doesn't keep saying the coach is thinking", announce !== "Coach is thinking", announce);
    if (shots) await page.screenshot({ path: `${shots}/coach-markdown-${engine.name()}-1440.png` });

    await ask(page, "A warmer opening?");
    await page.getByRole("button", { name: "Use this" }).waitFor({ timeout: 10000 }).catch(() => {});
    const reason = await page.locator(".coach-proposal-reason").innerText().catch(() => "");
    ok("a proposal's reason has no sentence labels either", !/\bS\d/.test(reason) && reason.includes("“Good morning, judges.”"), reason);
    await page.getByRole("button", { name: "Use this" }).click();
    await page.locator("#toast", { hasText: "Coach's edit used" }).waitFor({ timeout: 5000 }).catch(() => {});
    await page.locator("#toast").getByRole("button", { name: "Undo" }).click();
    await page.locator("#toast", { hasText: "Coach's edit undone" }).waitFor({ timeout: 5000 }).catch(() => {});
    const undone = await page.evaluate(() => ({ toast: document.querySelector("#toast")?.textContent ?? "", actions: document.querySelectorAll("#toast .toast-action").length,
      script: document.querySelector("#script")?.textContent ?? "", proposals: document.querySelectorAll(".coach-proposal").length }));
    ok("after Undo the notice says the edit was undone, with nothing more to do", undone.toast.includes("Coach's edit undone") && undone.actions === 0, undone);
    ok("the student's words are back and the proposal is offered again", undone.script.includes("Good morning, judges.") && undone.proposals === 1, undone);
    const offerSeen = await page.evaluate(() => {
      const offer = document.querySelector(".coach-proposal")?.getBoundingClientRect(), box = document.querySelector("#composer")?.getBoundingClientRect();
      return offer && box ? { offer: Math.round(offer.bottom), box: Math.round(box.top) } : null;
    });
    ok("the thread scrolls to the offer, above the message box", !!offerSeen && offerSeen.offer <= offerSeen.box, offerSeen);
    await page.getByRole("button", { name: "Use this" }).click(); await page.waitForTimeout(800);
    ok("it can be used again", (await page.locator("#script").innerText()).includes("Good morning, everyone."));
    ok("no page errors in the workspace coach", errors.length === 0, errors);
    await page.context().close();
  });

  // The coach panel on a phone renders the same way.
  await section(async () => {
    const { page, errors } = await workspace({ width: 390, height: 844 }, async (_call, route) => route.fulfill(say("**Breathe** first.\n\n1. Say S1 slowly\n2. Then S2")));
    await ask(page, "Help?");
    await page.waitForSelector("#thread .said-coach ol li", { timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(600);
    const reply = await page.evaluate(() => document.querySelector("#thread .said-coach")?.textContent ?? "");
    ok("on a phone the coach panel shows a numbered list with the sentences' words", reply.includes("Breathe") && !reply.includes("*") && !/\bS\d/.test(reply) && (await page.locator("#thread .said-coach ol li").count()) === 2, reply);
    if (shots) await page.screenshot({ path: `${shots}/coach-markdown-${engine.name()}-390.png` });
    ok("no page errors in the phone coach", errors.length === 0, errors);
    await page.context().close();
  });

  // A drill the coach offers is a card in the thread; Drill this opens Drill a part with that part chosen, and starts it.
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) await section(async () => {
    const { page, errors } = await workspace(viewport, async (call, route) => {
      if (call === 1) return route.fulfill(drill(2, 3, "S2 and S3 slipped in your last takes."));
      return route.fulfill(say("Try that part three times in a row."));
    });
    await ask(page, "What should I drill?");
    await page.getByRole("button", { name: "Drill this", exact: true }).waitFor({ timeout: 10000 }).catch(() => {});
    const card = await page.locator(".coach-proposal").innerText().catch(() => "");
    ok(`${viewport.width}: the coach's drill shows as a card naming the part by its words`, card.includes("“Today I want to tell you…”") && !/\bS\d/.test(card), card);
    await page.getByRole("button", { name: "Drill this", exact: true }).click(); await page.waitForTimeout(900);
    const sheet = await page.evaluate(() => {
      const open = document.querySelector(".slab-sheet:not([inert])");
      const chosen = [...(open?.querySelectorAll(".sheet-row[aria-pressed=true]") ?? [])].map(row => row.textContent);
      const start = [...(open?.querySelectorAll("button") ?? [])].find(button => button.textContent === "Drill this part");
      const r = start?.getBoundingClientRect();
      return { heading: open?.querySelector("h2, h1")?.textContent ?? "", sections: [...(open?.querySelectorAll("h2") ?? [])].map(h => h.textContent), chosen,
        reachable: !!r && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest("button") === start };
    });
    ok(`${viewport.width}: Drill this opens Drill a part with the coach's part first and chosen`, sheet.sections[0] === "From your coach" && sheet.chosen.length === 1 && sheet.chosen[0].startsWith("Today I want"), sheet);
    ok(`${viewport.width}: its start button is in reach`, sheet.reachable, sheet);
    if (shots) await page.screenshot({ path: `${shots}/coach-drill-${engine.name()}-${viewport.width}.png` });
    await page.getByRole("button", { name: "Drill this part" }).click();
    const started = await page.waitForFunction(() => /Listening/.test(document.querySelector("#listening")?.textContent ?? ""), null, { timeout: 15000 }).then(() => true, () => false);
    ok(`${viewport.width}: and the drill starts`, started);
    await page.keyboard.press("Escape"); await page.waitForTimeout(600);
    ok(`${viewport.width}: no page errors with the coach's drill`, errors.length === 0, errors);
    await page.context().close();
  });

  // With the free AI off, the workspace coach offers to turn it on in a calm note, not as an error.
  await section(async () => {
    const opened = await open({ width: 1440, height: 900 }, async (_call, route) => route.fulfill(say("Hello.")), { freeAI: false, hash: "?demo" });
    const { page, errors } = opened;
    await page.waitForSelector("#script p", { timeout: 20000 }); await page.waitForTimeout(800);
    if (await page.locator("#coach[inert]").count()) { await page.click("#toggle-coach"); await page.waitForTimeout(700); }
    await ask(page, "Hi");
    await page.getByRole("button", { name: "Turn on the free AI" }).waitFor({ timeout: 8000 }).catch(() => {});
    const offer = await page.evaluate(() => ({ offer: !!document.querySelector("#thread .coach-offer"), alert: !!document.querySelector("#thread .coach-error, #thread [role=alert]") }));
    ok("the free-AI offer is a calm note with its button, not an alert", offer.offer && !offer.alert, offer);
    if (builtIn) {
      await page.getByRole("button", { name: "Turn on the free AI" }).click();
      await page.waitForFunction(() => /Hello\./.test(document.querySelector("#thread")?.textContent ?? ""), null, { timeout: 10000 }).catch(() => {});
      ok("turning it on answers the waiting message", /Hello\./.test(await coachText(page)));
    }
    ok("no page errors with the offer", errors.length === 0, errors);
    await page.context().close();
  });

  // A slow free AI says so, then tries another model; a dropped connection is named as one.
  await section(async () => {
    let release;
    const { page, context, errors } = await workspace({ width: 1440, height: 900 }, async (call, route, context) => {
      if (call === 1) return new Promise(resolve => { release = () => resolve(route.abort("timedout").catch(() => {})); });
      if (call === 2) return route.fulfill(say("Sorry for the wait."));
      if (call === 3) return route.abort("internetdisconnected");
      if (call === 4) { await context.setOffline(true); return route.fulfill(stream([{ choices: [{ index: 0, delta: { content: "Half a rep" }, finish_reason: null }] }], false)); }
      return route.fulfill(say("Back again."));
    });
    await ask(page, "Help me with the ending.");
    await page.waitForTimeout(10_800);
    const slow = await page.evaluate(() => ({ wait: document.querySelector(".coach-thinking .thinking-wait")?.textContent ?? "", shown: !document.querySelector(".coach-thinking")?.hidden,
      verb: getComputedStyle(document.querySelector(".coach-thinking .thinking-verb")).display }));
    ok("after 10 s with no text the thinking line says the free AI can be slow", slow.shown && slow.wait === "Still thinking. The free AI can be slow." && slow.verb === "none", slow);
    if (shots) await page.screenshot({ path: `${shots}/coach-slow-${engine.name()}-1440.png` });
    await page.locator(".coach-thinking .thinking-wait", { hasText: "Trying another free model…" }).waitFor({ timeout: 15_000 }).catch(() => {});
    await page.waitForFunction(() => /Sorry for the wait\./.test(document.querySelector("#thread")?.textContent ?? ""), null, { timeout: 15_000 }).catch(() => {});
    ok("a silent model gives way to the next, which answers", /Sorry for the wait\./.test(await coachText(page)));
    release?.();

    await ask(page, "And now?");
    await page.getByRole("button", { name: "Try again" }).waitFor({ timeout: 10000 }).catch(() => {});
    let thread = await coachText(page);
    ok("a failed request is a dropped connection, with Try again", thread.includes("The connection dropped.") && thread.includes("Check your internet and try again.") && !thread.includes("couldn't use"), thread.slice(-200));
    await page.getByRole("button", { name: "Try again" }).click();
    await page.getByRole("button", { name: "Try again" }).waitFor({ timeout: 10000 }).catch(() => {});
    thread = await coachText(page);
    ok("a reply cut off while offline is a dropped connection too", thread.includes("The connection dropped.") && !thread.includes("couldn't use"), thread.slice(-200));
    if (shots) await page.screenshot({ path: `${shots}/coach-dropped-${engine.name()}-1440.png` });
    await context.setOffline(false);
    await page.getByRole("button", { name: "Try again" }).click();
    await page.waitForFunction(() => /Back again\./.test(document.querySelector("#thread")?.textContent ?? ""), null, { timeout: 10000 }).catch(() => {});
    ok("Try again answers once the connection is back", /Back again\./.test(await coachText(page)));
    ok("no page errors on a slow or dropped connection", errors.length === 0, errors);
    await page.context().close();
  });

  // With the coach panel closed, a failed reply leaves a notice that opens the coach.
  await section(async () => {
    const { page, errors } = await workspace({ width: 1440, height: 900 }, async (call, route) => {
      if (call === 1) { await new Promise(resolve => setTimeout(resolve, 1200)); return route.abort("internetdisconnected"); }
      return route.fulfill(say("Hello."));
    });
    await ask(page, "Quick question");
    await page.click("#toggle-coach"); await page.waitForTimeout(700);
    await page.locator("#toast", { hasText: "The connection dropped." }).waitFor({ timeout: 8000 }).catch(() => {});
    const notice = await page.evaluate(() => ({ text: document.querySelector("#toast")?.textContent ?? "", hidden: document.querySelector("#toast")?.hidden }));
    ok("a failure with the coach closed shows a notice with the problem", !notice.hidden && notice.text.includes("The connection dropped.") && notice.text.includes("Open coach"), notice);
    if (shots) await page.screenshot({ path: `${shots}/coach-closed-failure-${engine.name()}-1440.png` });
    await page.locator("#toast").getByRole("button", { name: "Open coach" }).click(); await page.waitForTimeout(800);
    ok("Open coach opens the coach on the problem", (await page.locator("#coach[inert]").count()) === 0 && (await coachText(page)).includes("The connection dropped."));
    ok("no page errors with the coach closed", errors.length === 0, errors);
    await page.context().close();
  });

  // The Home coach as a sheet on a phone: wide Markdown replies, no labels, a calm free-AI offer, and Settings on top.
  await section(async () => {
    const { page, errors } = await open({ width: 390, height: 844 }, async (call, route) => {
      if (call === 1) return route.fulfill(say("Your **Refill** speech is close. In its first tab, S3 slips most often, so practise that line slowly before the opening."));
      return route.fulfill({ status: 401, headers: { "content-type": "application/json", ...cors }, body: JSON.stringify({ error: { message: "nope", code: 401 } }) });
    }, { freeAI: false, hash: "#/home" });
    await page.waitForSelector("#account", { timeout: 20000 }); await page.waitForTimeout(800);
    await page.getByRole("button", { name: "Ask your coach" }).click(); await page.waitForTimeout(700);
    await page.fill(".home-coach-sheet .composer input", "What next?"); await page.press(".home-coach-sheet .composer input", "Enter");
    if (builtIn) {
    await page.getByRole("button", { name: "Turn on the free AI" }).waitFor({ timeout: 8000 }).catch(() => {});
    const offer = await page.evaluate(() => ({ alert: !!document.querySelector(".home-coach [role=alert]"), error: !!document.querySelector(".home-coach .coach-error"),
      offer: document.querySelector(".home-coach .coach-offer")?.textContent ?? "" }));
    ok("turning on the free AI is a calm offer, not an error", !offer.alert && !offer.error && offer.offer.includes("Turn on the free AI"), offer);
    if (shots) await page.screenshot({ path: `${shots}/home-coach-offer-${engine.name()}-390.png` });
    await page.getByRole("button", { name: "Turn on the free AI" }).click();
    await page.waitForSelector(".home-coach .said-coach b", { timeout: 10000 }).catch(() => {});
    const reply = await page.evaluate(() => {
      const coach = document.querySelector(".home-coach .said-coach");
      const thread = document.querySelector(".home-coach .thread");
      return { text: coach?.textContent ?? "", bold: coach?.querySelector("b")?.textContent ?? "", width: coach?.getBoundingClientRect().width ?? 0,
        thread: (thread?.clientWidth ?? 0) - parseFloat(getComputedStyle(thread).paddingLeft) - parseFloat(getComputedStyle(thread).paddingRight), cap: parseFloat(getComputedStyle(coach).maxWidth) };
    });
    ok("the Home coach renders Markdown and says sentence 3, not S3", reply.bold === "Refill" && reply.text.includes("sentence 3") && !/\bS\d/.test(reply.text), reply.text);
    ok("in the sheet a reply uses the thread's width", reply.width >= reply.thread - 2, reply);
    if (shots) await page.screenshot({ path: `${shots}/home-coach-reply-${engine.name()}-390.png` });
    await page.fill(".home-coach-sheet .composer input", "And then?"); await page.press(".home-coach-sheet .composer input", "Enter");
    }
    await page.getByRole("button", { name: "Open AI settings" }).waitFor({ timeout: 8000 }).catch(() => {});
    await page.getByRole("button", { name: "Open AI settings" }).click(); await page.waitForTimeout(1000);
    const after = await page.evaluate(() => ({ hash: location.hash, sheetOpen: !!document.querySelector("dialog.modal-sheet-layer[open] .home-coach") }));
    ok("Open AI settings closes the coach sheet before showing Settings", after.hash === "#/settings/ai/openrouter" && !after.sheetOpen, after);
    if (shots) await page.screenshot({ path: `${shots}/home-coach-settings-${engine.name()}-390.png` });
    ok("no page errors in the Home coach", errors.length === 0, errors);
    await page.context().close();
  });

  // The Home coach in the wide column: replies wider than the panel's 30ch, up to 62ch; slow replies say so.
  await section(async () => {
    let release;
    const { page, errors } = await open({ width: 1440, height: 900 }, async (call, route) => {
      if (call === 1) return new Promise(resolve => { release = () => resolve(route.fulfill(say("A **long** answer about S3 that keeps going so that it needs more than thirty characters on every line to be read comfortably at a glance."))); });
      return route.fulfill(say("Fine."));
    }, { hash: "#/home" });
    await page.waitForSelector("#account", { timeout: 20000 });
    await page.getByRole("button", { name: "English sample" }).click(); await page.waitForSelector("#script p", { timeout: 15000 });
    await page.goto(base + "#/home"); await page.waitForSelector(".home-companion .home-buddy", { timeout: 15000 }); await page.waitForTimeout(800);
    await page.getByRole("button", { name: "Ask your coach" }).click(); await page.waitForTimeout(600);
    await page.keyboard.type("Which speech?"); await page.keyboard.press("Enter");
    await page.waitForTimeout(10_800);
    const status = await page.locator(".home-coach [role=status]").innerText().catch(() => "");
    ok("the Home coach says a slow free AI is slow", status === "Still thinking. The free AI can be slow.", status);
    release?.();
    await page.waitForSelector(".home-coach .said-coach", { timeout: 10000 }).catch(() => {});
    const width = await page.evaluate(() => {
      const coach = document.querySelector(".home-coach .said-coach"), size = parseFloat(getComputedStyle(coach).fontSize);
      return { width: coach.getBoundingClientRect().width, thirty: size * 30 * 0.5, cap: getComputedStyle(coach).maxWidth };
    });
    ok("in the wide column a reply is wider than the panel's cap", width.width > width.thirty * 1.3, width);
    const text = await page.locator(".home-coach .said-coach").innerText().catch(() => "");
    ok("the wide Home coach renders Markdown and says sentence 3, not S3", (await page.locator(".home-coach .said-coach b").count()) === 1 && text.includes("sentence 3") && !text.includes("*"), text);
    if (shots) await page.screenshot({ path: `${shots}/home-coach-column-${engine.name()}-1440.png` });
    ok("no page errors in the wide Home coach", errors.length === 0, errors);
    await page.context().close();
  });

  // The judge: labels and Markdown in its words, sections with nothing in them left out, toughness only before a
  // question, and a sheet as tall as its content on a portrait iPad.
  for (const viewport of [{ width: 1024, height: 1366 }, { width: 390, height: 844 }, { width: 1440, height: 900 }]) await section(async () => {
    let release;
    const { page, errors } = await workspace(viewport, async (call, route) => {
      const question = () => route.fulfill(say(JSON.stringify({ question: "Why does **S2** matter to the judges?", sentences: [2] })));
      if (call === 1 && viewport.width !== 1024) return question();
      if (call === 1) return new Promise(resolve => { release = () => resolve(question()); });
      return route.fulfill(say(JSON.stringify({ coverage: "missing", strengths: "", nextTime: "Start from S2 and say *why* it matters.", sentences: [2] })));
    });
    if (await page.locator("#coach:not([inert])").count() && viewport.width < 1100) {
      await page.click(await page.locator("#close-coach").isVisible() ? "#close-coach" : "#toggle-coach"); await page.waitForTimeout(600);
    }
    await page.click("#more"); await page.waitForTimeout(300);
    await page.getByRole("menuitem", { name: "Judge round" }).click(); await page.waitForTimeout(900);
    const sheetBox = () => page.evaluate(() => { const r = document.querySelector(".slab-sheet:not([hidden])").getBoundingClientRect(); return { top: Math.round(r.top), height: Math.round(r.height) }; });
    const intro = await sheetBox();
    ok(`${viewport.width}×${viewport.height}: the intro shows the toughness choice`, await page.locator(".judge-toughness").count() === 1);
    ok(`${viewport.width}×${viewport.height}: the judge sheet is as tall as its content`, intro.height < viewport.height * 0.75, intro);
    if (shots) await page.screenshot({ path: `${shots}/judge-intro-${engine.name()}-${viewport.width}.png` });
    await page.getByRole("button", { name: "Ask me a question" }).click();
    if (viewport.width === 1024) {
      await page.waitForTimeout(10_800);
      const status = await page.evaluate(() => [...document.querySelectorAll(".slab-sheet [role=status]")].map(element => element.textContent).join(" | "));
      ok("the judge says a slow free AI is slow", status.includes("Still thinking. The free AI can be slow."), status);
    }
    release?.();
    await page.waitForSelector(".judge-question", { timeout: 10000 }).catch(() => {});
    const question = await page.evaluate(() => ({ text: document.querySelector(".judge-question")?.textContent ?? "", bold: document.querySelector(".judge-question b")?.textContent ?? "" }));
    ok(`${viewport.width}×${viewport.height}: the question shows bold and the sentence's words, not S2`, !/\bS\d/.test(question.text) && question.bold.startsWith("“") && !question.text.includes("*"), question);
    ok(`${viewport.width}×${viewport.height}: no toughness choice while a question is asked`, await page.locator(".judge-toughness").count() === 0);
    if (shots) await page.screenshot({ path: `${shots}/judge-question-${engine.name()}-${viewport.width}.png` });
    await page.waitForSelector(".judge-feedback", { timeout: 30000 }).catch(() => {});
    const feedback = await page.evaluate(() => ({ headings: [...document.querySelectorAll(".judge-feedback h3")].map(h => h.textContent),
      text: document.querySelector(".judge-feedback")?.textContent ?? "", toughness: !!document.querySelector(".judge-toughness") }));
    ok(`${viewport.width}×${viewport.height}: feedback leaves out a section with nothing in it`, !feedback.headings.includes("What worked") && feedback.headings.includes("Try next time"), feedback.headings);
    ok(`${viewport.width}×${viewport.height}: feedback has no labels or stars`, feedback.text.length > 0 && !/\bS\d/.test(feedback.text) && !feedback.text.includes("*"), feedback.text);
    ok(`${viewport.width}×${viewport.height}: no toughness choice with the feedback`, !feedback.toughness);
    const after = await sheetBox();
    ok(`${viewport.width}×${viewport.height}: the feedback sheet still fits the screen`, after.top >= 0, after);
    if (shots) await page.screenshot({ path: `${shots}/judge-feedback-${engine.name()}-${viewport.width}.png` });
    ok(`${viewport.width}×${viewport.height}: no page errors in the judge`, errors.length === 0, errors);
    await page.context().close();
  });
  await browser.close();
});
console.log(failed ? `${failed} failed` : "all passed");
process.exitCode = failed ? 1 : 0;
