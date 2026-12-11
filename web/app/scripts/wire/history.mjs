// Back and Forward between tabs: the shown tab, Rehearse, and the tab highlight all follow the route, as after a click.
// Usage: node app/scripts/wire/history.mjs [chromium|webkit]   (starts its own dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const { chromium, webkit } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
let failed = 0;
const ok = (name, pass, detail = "") => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${name}${detail === "" ? "" : "  " + JSON.stringify(detail)}`); };

await withApp(async base => {
  const browser = await engine.launch(launchOptions(engine));
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(base + "?demo");
  await page.waitForSelector("#script p", { timeout: 20000 });
  await page.waitForTimeout(1200);
  const state = () => page.evaluate(() => {
    const current = document.querySelector("#tabs .tab[aria-current='page']");
    const lens = document.querySelector("#tabs .lens")?.getBoundingClientRect();
    const box = current?.getBoundingClientRect();
    return {
      tab: current?.textContent?.trim() ?? null,
      mode: document.querySelector("#app")?.dataset.mode ?? null,
      words: (document.querySelector("#col")?.textContent ?? "").trim().split(/\s+/).filter(Boolean).length,
      lensOnTab: !!(lens && box && Math.abs(lens.top - box.top) < 4 && lens.height > 0),
    };
  });
  const start = await state(), first = start.tab;
  ok("the sample opens with words", start.words > 0, start);

  // An empty tab, then the first tab, then the empty one again: three entries in the history.
  await page.click("#add-tab");
  await page.waitForSelector("#tabs input");
  await page.fill("#tabs input", "Empty notes");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(1200);
  await page.locator("#tabs .tab", { hasText: first }).click(); await page.waitForTimeout(800);
  await page.locator("#tabs .tab", { hasText: "Empty notes" }).click(); await page.waitForTimeout(800);
  ok("the empty tab is open", (await state()).tab === "Empty notes", await state());

  await page.goBack(); await page.waitForTimeout(1200);
  const back = await state();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/history-back.png` });
  ok("Back opens the first tab", back.tab === first && back.words > 0, back);
  ok("the highlight follows Back", back.lensOnTab, back);
  await page.click("#rehearse"); await page.waitForTimeout(1500);
  const rehearsing = await state();
  ok("Rehearse starts after Back", rehearsing.mode === "rehearse", rehearsing);
  if (rehearsing.mode === "rehearse") { await page.keyboard.press("Escape"); await page.waitForTimeout(2500); await page.keyboard.press("Escape"); await page.waitForTimeout(800); }

  await page.goForward(); await page.waitForTimeout(1200);
  const forward = await state();
  ok("Forward opens the empty tab", forward.tab === "Empty notes", forward);
  ok("the highlight follows Forward", forward.lensOnTab, forward);
  await page.keyboard.press("Escape"); await page.waitForTimeout(400);
  await page.keyboard.press("r"); await page.waitForTimeout(800);
  ok("R does nothing on the empty tab", (await state()).mode !== "rehearse" && (await state()).words === 0, await state());
  const notice = () => page.evaluate(() => { const toast = document.querySelector("#toast"); return toast && !toast.hidden ? toast.textContent : ""; });
  ok("but says why", /Write your speech in this tab first/.test(await notice()), await notice());
  for (const press of [() => page.click("#rehearse", { force: true }), () => page.click("#blackout", { force: true }),
    async () => { await page.click("#more"); await page.waitForTimeout(300); await page.getByRole("menuitem", { name: "Drill a part" }).click({ force: true }); }]) {
    await page.evaluate(() => { document.querySelector("#toast").hidden = true; });
    await press(); await page.waitForTimeout(800);
    const after = await state();
    ok("a tap on Rehearse, Blackout or Drill says why too, and starts nothing", after.mode !== "rehearse" && /Write your speech/.test(await notice())
      && await page.locator(".slab-sheet:not([hidden]):not([inert])").count() === 0, { mode: after.mode, notice: await notice() });
  }
  ok("no page errors", errors.length === 0, errors);
  await browser.close();
});
console.log(failed ? `${failed} failed` : "all passed");
process.exitCode = failed ? 1 : 0;
