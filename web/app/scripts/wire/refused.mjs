// When storage refuses a tab change (add, rename, delete), the toast says so and the sidebar shows what is stored again,
// with the highlight on the open tab; and ?demo on a library that refuses says so. Storage is made to refuse document
// writes from inside the page.
// Usage: node app/scripts/wire/refused.mjs [chromium|webkit]   (starts its own dev server)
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
  await page.addInitScript(() => {
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (stores, mode, ...rest) {
      const names = typeof stores === "string" ? [stores] : [...stores];
      if (window.refuseWrites && mode === "readwrite" && names.includes("documentop")) throw new DOMException("Refused for the check", "QuotaExceededError");
      return transaction.call(this, stores, mode, ...rest);
    };
  });
  await page.goto(base + "?demo");
  await page.waitForSelector("#script p", { timeout: 20000 });
  await page.waitForTimeout(1200);
  const state = () => page.evaluate(() => {
    const current = document.querySelector("#tabs .tab[aria-current='page']");
    const lens = document.querySelector("#tabs .lens")?.getBoundingClientRect(), box = current?.getBoundingClientRect();
    return {
      tabs: [...document.querySelectorAll("#tabs .tab")].map(t => t.textContent.trim()),
      current: current?.textContent?.trim() ?? null,
      lensOnTab: !!(lens && box && Math.abs(lens.top - box.top) < 4),
      toast: document.querySelector("#toast")?.textContent?.trim() ?? "",
    };
  });
  const before = await state();
  await page.evaluate(() => { window.refuseWrites = true; });

  await page.locator("#tabs .tab", { hasText: before.tabs[1] }).dblclick();
  await page.waitForSelector("#tabs input");
  await page.fill("#tabs input", "Renamed here");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(1500);
  const renamed = await state();
  ok("a refused rename says so", /name couldn't be saved/.test(renamed.toast), renamed);
  ok("a refused rename shows the stored name again", JSON.stringify(renamed.tabs) === JSON.stringify(before.tabs), renamed);

  await page.locator("#tabs .tab", { hasText: before.tabs[2] }).click(); await page.waitForTimeout(600);
  await page.click("#more"); await page.waitForTimeout(300); await page.click('#more-menu [data-act="delete"]');
  await page.waitForTimeout(1500);
  const deleted = await state();
  ok("a refused delete says so", /couldn't be deleted/.test(deleted.toast), deleted);
  ok("a refused delete shows the tab again", JSON.stringify(deleted.tabs) === JSON.stringify(before.tabs), deleted);
  ok("the highlight sits on the open tab after a refused delete", deleted.lensOnTab, deleted);

  // Add tab saves the new tab at once, before it has a name, so a refused add fails straight away.
  const open = deleted.current;
  await page.click("#add-tab");
  await page.waitForTimeout(1500);
  const added = await state();
  ok("a refused add says so", /couldn't be added/.test(added.toast), added);
  ok("a refused add leaves no tab or name field behind", JSON.stringify(added.tabs) === JSON.stringify(before.tabs) && !(await page.$("#tabs input")), added);
  ok("a refused add goes back to the open tab", added.current === open && added.lensOnTab, added);

  await page.evaluate(() => { window.refuseWrites = false; });
  await page.reload(); await page.waitForSelector("#script p", { timeout: 20000 }); await page.waitForTimeout(800);
  ok("after a reload the stored tabs are unchanged", JSON.stringify((await state()).tabs) === JSON.stringify(before.tabs), await state());

  // A fresh profile that can't create documents: ?demo can't make its speech, and says so instead of loading forever.
  const fresh = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await fresh.addInitScript(() => {
    // Only creating a document is refused, so the library itself still opens.
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, ...rest) {
      if (this.name === "documentop" && value?.payload?.action === "create") throw new DOMException("Refused for the check", "QuotaExceededError");
      return put.call(this, value, ...rest);
    };
  });
  await fresh.goto(base + "?demo");
  await fresh.waitForTimeout(5000);
  const screen = await fresh.evaluate(() => document.querySelector("#root")?.textContent?.replace(/\s+/g, " ").trim() ?? "");
  ok("a demo speech that can't be made says so, with a way on", /couldn't be made/.test(screen) && /Try again/.test(screen) && /Go to your speeches/.test(screen), screen.slice(0, 160));
  await browser.close();
});
console.log(failed ? `${failed} failed` : "all passed");
process.exitCode = failed ? 1 : 0;
