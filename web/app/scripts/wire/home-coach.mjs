// The coach on Home: tapping the buddy opens it (in the buddy's column on a wide screen, as a sheet in the portrait and
// phone layouts and on first run), a question goes out with every speech in it, the answer shows, and closing gives
// the buddy back with the conversation kept. The app's Claude proxy is a stand-in.
// Usage: node app/scripts/wire/home-coach.mjs [chromium|webkit]   (starts its own dev server)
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
  const open = async viewport => {
    const page = await browser.newPage({ viewport });
    const errors = [], sent = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route(proxyRoute, async route => {
      sent.push(JSON.stringify(route.request().postDataJSON()));
      await route.fulfill(claudeReply("Practise the science pitch next."));
    });
    await page.goto(base + "#/home");
    await page.waitForSelector("#account", { timeout: 20000 }); await page.waitForTimeout(800);
    return { page, errors, sent };
  };

  // First run: no speeches yet, so the coach opens as a sheet.
  {
    const { page, errors } = await open({ width: 1440, height: 900 });
    await page.getByRole("button", { name: "Ask your coach" }).click(); await page.waitForTimeout(600);
    ok("on first run the buddy opens the coach as a sheet", await page.locator(".home-coach-sheet .composer input").isVisible());
    const sheet = await page.evaluate(() => ({ avatar: !!document.querySelector(".home-coach-sheet .home-coach-buddy"),
      height: Math.round(document.querySelector(".home-coach-sheet")?.getBoundingClientRect().height ?? 0), screen: innerHeight }));
    ok("the sheet has the buddy at its top, and before a message it is only as tall as its note", sheet.avatar && sheet.height < sheet.screen * 0.45, sheet);
    await page.keyboard.press("Escape"); await page.waitForTimeout(700);
    ok("Escape closes it", !(await page.locator(".home-coach-sheet .composer input").isVisible()));
    ok("no page errors on first run", errors.length === 0, errors);
    await page.close();
  }

  // A wide library: the buddy's column becomes the conversation.
  {
    const { page, errors, sent } = await open({ width: 1440, height: 900 });
    await page.getByRole("button", { name: "English sample" }).click();
    await page.waitForSelector("#script p", { timeout: 15000 });
    await page.goto(base + "#/home"); await page.waitForSelector(".home-companion .home-buddy", { timeout: 15000 }); await page.waitForTimeout(800);
    await page.getByRole("button", { name: "Ask your coach" }).click(); await page.waitForTimeout(600);
    const column = await page.evaluate(() => ({ inColumn: !!document.querySelector(".home-companion[data-coach] .composer"), focused: document.activeElement?.getAttribute("aria-label") }));
    ok("on a wide Home the coach opens in the buddy's column, ready to type", column.inColumn && column.focused === "Message your coach", column);
    const boxAt = () => page.evaluate(() => Math.round(document.querySelector(".home-companion[data-coach] .composer")?.getBoundingClientRect().bottom ?? 0));
    const startBox = await boxAt();
    ok("its message box sits at the column's foot", startBox > 900 - 120, startBox);
    await page.keyboard.type("Which speech should I practise?"); await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Turn on the free AI" }).waitFor({ timeout: 8000 }).catch(() => {});
    ok("a fresh device asks once to turn on the free AI", await page.getByRole("button", { name: "Turn on the free AI" }).count() === 1);
    // By keyboard: the offer's button goes once used, and focus must stay in the coach, not fall to the page.
    await page.getByRole("button", { name: "Turn on the free AI" }).focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => /Practise the science pitch next\./.test(document.querySelector(".home-coach-column")?.textContent ?? ""), null, { timeout: 10000 }).catch(() => {});
    const kept = await page.evaluate(() => ({ inCoach: !!document.activeElement?.closest(".home-coach"), focus: document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName }));
    ok("after Turn on the free AI, focus stays in the coach", kept.inCoach, kept);
    const thread = await page.locator(".home-coach-column .thread").innerText();
    ok("the answer shows under the question", /Which speech should I practise\?[\s\S]*Practise the science pitch next\./.test(thread), thread.slice(0, 160));
    ok("and the message box hasn't moved", (await boxAt()) === startBox, { before: startBox, after: await boxAt() });
    ok("the question went out with the student's speeches in it", sent.length > 0 && sent.at(-1).includes("Sample pitch") && sent.at(-1).includes("The student's speeches"), sent.length);
    await page.getByRole("button", { name: "Close the coach" }).click(); await page.waitForTimeout(500);
    const closed = await page.evaluate(() => ({ buddy: !!document.querySelector(".home-companion > .home-buddy"), focus: document.activeElement?.getAttribute("aria-label") }));
    ok("closing gives the buddy back, with focus on it", closed.buddy && closed.focus === "Ask your coach", closed);
    await page.getByRole("button", { name: "Ask your coach" }).click(); await page.waitForTimeout(600);
    ok("reopening keeps the conversation", /Practise the science pitch next\./.test(await page.locator(".home-coach-column .thread").innerText()));
    await page.keyboard.press("Escape"); await page.waitForTimeout(400);
    ok("Escape closes the column too", await page.locator(".home-companion > .home-buddy").count() === 1);
    ok("no page errors on the wide Home", errors.length === 0, errors);
    await page.close();
  }

  // A phone: the buddy's band opens the coach as a sheet.
  {
    const { page, errors } = await open({ width: 390, height: 844 });
    await page.getByRole("button", { name: "English sample" }).click();
    await page.waitForSelector("#script p", { timeout: 15000 });
    await page.goto(base + "#/home"); await page.waitForSelector(".home-companion .home-buddy", { timeout: 15000 }); await page.waitForTimeout(800);
    await page.getByRole("button", { name: "Ask your coach" }).click(); await page.waitForTimeout(700);
    ok("on a phone the coach opens as a sheet", await page.locator(".home-coach-sheet .composer input").isVisible() && await page.locator(".home-companion[data-coach]").count() === 0);
    ok("with the buddy at its top", await page.locator(".home-coach-sheet .home-coach-buddy").count() === 1);
    await page.getByRole("button", { name: "Close" }).click(); await page.waitForTimeout(700);
    ok("and Close puts it away", !(await page.locator(".home-coach-sheet .composer input").isVisible()));
    ok("no page errors on the phone", errors.length === 0, errors);
    await page.close();
  }
  await browser.close();
});
console.log(failed ? `${failed} failed` : "all passed");
process.exitCode = failed ? 1 : 0;
