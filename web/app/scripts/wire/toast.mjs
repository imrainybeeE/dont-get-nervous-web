// The Undo toast stays while the pointer or keyboard focus is on it, leaves on its own otherwise, and leaves soon after
// its Undo is pressed from the keyboard. Three quick deletes keep three Undos, and the oldest still brings its tab back.
// Usage: node app/scripts/wire/toast.mjs [chromium|webkit]   (starts its own dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const { chromium, webkit } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
let failed = 0;
const ok = (name, pass, detail = "") => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${name}${detail === "" ? "" : "  " + JSON.stringify(detail)}`); };

await withApp(async base => {
  const browser = await engine.launch(launchOptions(engine));
  let page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(base + "?demo");
  await page.waitForSelector("#script p", { timeout: 20000 });
  await page.waitForTimeout(1200);
  const shown = () => page.evaluate(() => { const t = document.querySelector("#toast"); return !!t && !t.hidden && getComputedStyle(t).display !== "none"; });
  const tabs = () => page.$$eval("#tabs .tab", t => t.map(x => x.textContent.trim()));
  const deleteTab = async name => {
    await page.locator("#tabs .tab", { hasText: name }).click(); await page.waitForTimeout(500);
    await page.click("#more"); await page.waitForTimeout(300); await page.click('#more-menu [data-act="delete"]');
    await page.waitForSelector("#toast .toast-action", { timeout: 5000 });
  };
  const names = await tabs();

  await deleteTab(names[2]);
  await page.hover("#toast");
  await page.waitForTimeout(11000);
  ok("the toast stays while the pointer is on it", await shown());
  await page.mouse.move(700, 300);
  await page.waitForTimeout(10800);
  ok("it leaves once the pointer has gone", !(await shown()));

  await deleteTab(names[1]);
  await page.mouse.move(700, 300);
  await page.focus("#toast .toast-action");
  await page.waitForTimeout(11000);
  ok("the toast stays while its Undo has focus", await shown());
  await page.keyboard.press("Enter");
  await page.waitForTimeout(2500);
  ok("Undo from the keyboard brings the tab back", (await tabs()).includes(names[1]), await tabs());
  ok("and the toast leaves soon after", !(await shown()));

  await deleteTab(names[1]);
  await page.mouse.move(700, 300);
  await page.waitForTimeout(10800);
  ok("left alone, the toast leaves on its own", !(await shown()));

  // A fresh browser, so the tabs deleted above are all here again.
  await page.close();
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(base + "?demo");
  await page.waitForSelector("#script p", { timeout: 20000 });
  await page.waitForTimeout(1200);
  await page.click("#add-tab"); await page.waitForTimeout(500);
  await page.keyboard.type("Spare"); await page.keyboard.press("Enter"); await page.waitForTimeout(1000);
  const three = await tabs();
  for (const name of three.slice(0, 3)) { await deleteTab(name); await page.mouse.move(700, 300); await page.waitForTimeout(700); }
  const undos = await page.locator(".toast-action", { hasText: "Undo" }).count();
  ok("three quick deletes keep three Undos", undos === 3, undos);
  const edges = await page.evaluate(() => [...document.querySelectorAll(".toast-earlier, #toast")].map(t => { const r = t.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right)]; }));
  ok("stacked notices line up", edges.length === 3 && edges.every(([l, r]) => l === edges[0][0] && r === edges[0][1]), edges);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/toast-stack-${engine.name()}.png` });
  await page.locator(".toast-earlier .toast-action", { hasText: "Undo" }).first().click();
  await page.waitForTimeout(1500);
  ok("the oldest Undo still brings its tab back", (await tabs()).includes(three[0]), await tabs());
  await page.locator("#toast .toast-dismiss").click();
  await page.waitForTimeout(500);
  ok("× puts a notice away at once", !(await shown()));
  await browser.close();
});
console.log(failed ? `${failed} failed` : "all passed");
process.exitCode = failed ? 1 : 0;
