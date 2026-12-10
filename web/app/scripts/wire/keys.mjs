// Keyboard details: holding R starts one take (key repeat is ignored), and the logo reached by keyboard goes Home on Enter
// (on touch, the first tap opens it and the second goes Home).
// Usage: node app/scripts/wire/keys.mjs [chromium|webkit]   (starts its own dev server)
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
  await page.goto(base + "?demo");
  await page.waitForSelector("#script p", { timeout: 20000 });
  await page.waitForTimeout(1200);
  const mode = () => page.evaluate(() => document.querySelector("#app")?.dataset.mode ?? null);

  await page.evaluate(() => (document.activeElement instanceof HTMLElement) && document.activeElement.blur());
  await page.keyboard.down("r");
  await page.waitForTimeout(150);
  await page.keyboard.down("r");   // held: the browser repeats the key
  await page.keyboard.up("r");
  await page.waitForTimeout(800);
  ok("holding R starts one take", (await mode()) === "rehearse", await mode());
  if ((await mode()) === "rehearse") { await page.keyboard.press("Escape"); await page.waitForTimeout(2500); await page.keyboard.press("Escape"); await page.waitForTimeout(800); }

  await page.evaluate(() => document.querySelector("#script")?.focus());
  await page.focus("#logo");
  await page.waitForTimeout(500);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(800);
  const hash = await page.evaluate(() => location.hash);
  ok("Enter on the logo, reached by keyboard, goes Home", hash === "#/home", hash);

  // From the toolbar, the keyboard reaches the script (an Edit button, seen only when focused), then the coach.
  const tab = process.argv[2] === "webkit" ? "Alt+Tab" : "Tab";   // Safari tabs to buttons with Option+Tab
  await page.goto(base + "?demo"); await page.waitForSelector("#script p", { timeout: 20000 }); await page.waitForTimeout(1000);
  await page.focus("#more"); await page.keyboard.press(tab); await page.waitForTimeout(200);
  const reached = await page.evaluate(() => { const a = document.activeElement; return { text: a?.textContent?.trim(), width: Math.round(a?.getBoundingClientRect().width ?? 0) }; });
  ok("after the toolbar, Tab reaches Edit script, and it shows", reached.text === "Edit script" && reached.width > 40, reached);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/edit-script-focus-${process.argv[2] ?? "chromium"}.png` });
  // Chromium also stops on the scrolling script itself (arrow keys scroll it), then the coach.
  await page.keyboard.press(tab); await page.waitForTimeout(200);
  if (await page.evaluate(() => document.activeElement?.id === "script")) { await page.keyboard.press(tab); await page.waitForTimeout(200); }
  ok("the coach comes after the script", await page.evaluate(() => !!document.activeElement?.closest("#coach")), await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 80)));
  await page.focus(".script-edit");
  await page.keyboard.press("Enter"); await page.waitForTimeout(800);
  const editing = await page.evaluate(() => {
    const a = document.activeElement, sel = getSelection(), range = sel?.rangeCount ? sel.getRangeAt(0) : null;
    const before = range && a ? (() => { const r = document.createRange(); r.selectNodeContents(a); r.setEnd(range.startContainer, range.startOffset); return r.toString().length; })() : -1;
    const all = a ? (() => { const r = document.createRange(); r.selectNodeContents(a); return r.toString().length; })() : -1;
    return { editable: !!a?.isContentEditable || a?.tagName === "TEXTAREA", inScript: !!a?.closest("#col"), before, length: all };
  });
  ok("Enter opens the editor at the end of the script, with the keyboard in it",
    editing.editable && editing.inScript && editing.before > 0 && editing.before === editing.length, editing);
  await page.keyboard.type(" Thank you.");
  const seen = await page.evaluate(() => {
    const range = getSelection()?.getRangeAt(0), caret = range?.getClientRects()[0] ?? range?.startContainer.parentElement?.getBoundingClientRect();
    const view = document.getElementById("script")?.getBoundingClientRect();
    return caret && view ? { caret: [Math.round(caret.top), Math.round(caret.bottom)], view: [Math.round(view.top), Math.round(view.bottom)], screen: innerHeight } : null;
  });
  ok("what is typed there is in view", !!seen && seen.caret[0] >= seen.view[0] && seen.caret[1] <= Math.min(seen.view[1], seen.screen) - 40, seen);
  const first = await page.evaluate(() => document.activeElement?.innerText.split("\n")[0]);
  ok("typing straight away leaves the first heading alone", first === "# Opening", first);
  await page.keyboard.press("Escape"); await page.waitForTimeout(600);

  // ⌘. (or Ctrl+.) shows the main sheet only, and pressed again brings back the panels it hid.
  await page.goto(base + "?demo"); await page.waitForSelector("#script p", { timeout: 20000 }); await page.waitForTimeout(1000);
  const panels = () => page.evaluate(() => ["toggle-sidebar", "toggle-coach"].map(id => document.getElementById(id)?.getAttribute("aria-expanded")).join(","));
  const start = await panels();
  await page.keyboard.press("Control+."); await page.waitForTimeout(700);
  const only = await panels();
  await page.keyboard.press("Control+."); await page.waitForTimeout(700);
  const back = await panels();
  ok("Ctrl+. shows the main sheet only, and again brings the panels back", only === "false,false" && back === start && start !== "false,false", { start, only, back });

  // On touch the first tap opens the logo and the second goes Home.
  const touch = await browser.newPage({ viewport: { width: 1024, height: 1366 }, hasTouch: true });
  await touch.goto(base + "?demo");
  await touch.waitForSelector("#script p", { timeout: 20000 });
  await touch.waitForTimeout(1200);
  const before = await touch.evaluate(() => location.hash);
  await touch.tap("#logo"); await touch.waitForTimeout(600);
  const once = await touch.evaluate(() => ({ hash: location.hash, open: getComputedStyle(document.querySelector("#sb-top")).getPropertyValue("--logo") }));
  ok("on touch, the first tap opens the logo", once.hash === before && Number(once.open) > 0.9, once);
  await touch.tap("#logo"); await touch.waitForTimeout(600);
  ok("and the second goes Home", (await touch.evaluate(() => location.hash)) === "#/home");
  await browser.close();
});
console.log(failed ? `${failed} failed` : "all passed");
process.exitCode = failed ? 1 : 0;
