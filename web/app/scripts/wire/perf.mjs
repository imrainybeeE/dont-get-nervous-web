// What one change costs in storage, on a realistic library: 12 documents, 36 tabs and a few hundred document operations
// (DOCS=40 RENAMES=20 for a much bigger one).
// Counts IndexedDB transactions and whole-store reads (getAll) and the time until storage goes quiet, for one Script
// options change, one tab rename, and an idle stretch.
// Usage: node app/scripts/wire/perf.mjs [chromium|webkit]   (starts its own dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const { chromium, webkit } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;

await withApp(async base => {
  const browser = await engine.launch(launchOptions(engine));
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.addInitScript(() => {
    // `last` is when the last whole-store read finished: the once-a-second revision poll never reads a whole store.
    const stats = window.idbStats = { transactions: 0, getAll: 0, stores: {}, last: performance.now() };
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (...args) { stats.transactions++; return transaction.apply(this, args); };
    for (const proto of [IDBObjectStore.prototype, IDBIndex.prototype]) {
      const getAll = proto.getAll;
      proto.getAll = function (...args) {
        stats.getAll++; stats.last = performance.now();
        const store = (this instanceof IDBIndex ? this.objectStore : this).name;
        stats.stores[store] = (stats.stores[store] ?? 0) + 1;
        const request = getAll.apply(this, args);
        request.addEventListener("success", () => { stats.last = performance.now(); });
        return request;
      };
    }
  });
  await page.goto(base + "#/home");
  await page.waitForTimeout(1500);
  const first = await page.evaluate(async ([DOCS, RENAMES]) => {
    const { Backend } = await import("/src/backend/Backend.ts");
    const backend = await Backend.open();
    try {
      let first;
      for (let d = 0; d < DOCS; d++) {
        const doc = await backend.documents.create({ title: `Speech ${d + 1}`, body: "Good morning judges. Today I want to talk about memory.", language: "en" });
        first ??= doc;
        for (let t = 0; t < 2; t++) await backend.documents.addTab(doc.id, { title: `Part ${t + 2}`, body: "A second part of the speech, with a few more words." });
        const view = await backend.documents.document(doc.id);
        for (let r = 0; r < RENAMES; r++) await backend.documents.renameTab(view.tabs[r % view.tabs.length].script.id, `Part ${r}`);
      }
      return `#/doc/${first.id}/${first.tabs[0].script.id}`;
    } finally { backend.close(); }
  }, [Number(process.env.DOCS ?? 12), Number(process.env.RENAMES ?? 8)]);
  await page.goto(base + first); await page.reload();
  await page.waitForSelector("#script p", { timeout: 20000 });
  await page.waitForTimeout(2500);

  // Runs `act`, then waits until no whole store has been read for 1.5 s; reports what happened in between.
  const measure = async (label, act) => {
    await page.evaluate(() => { const s = window.idbStats; s.transactions = 0; s.getAll = 0; s.stores = {}; s.start = performance.now(); s.last = s.start; });
    await act();
    await page.waitForFunction(() => performance.now() - window.idbStats.last > 1500, null, { timeout: 30000, polling: 100 });
    const r = await page.evaluate(() => { const s = window.idbStats; return { transactions: s.transactions, getAll: s.getAll, stores: s.stores, ms: Math.round(s.last - s.start) }; });
    console.log(`${label.padEnd(28)} ${String(r.transactions).padStart(4)} transactions ${String(r.getAll).padStart(5)} getAll ${String(r.ms).padStart(6)} ms  ${JSON.stringify(r.stores)}`);
  };

  await page.click("#more"); await page.waitForTimeout(300);
  await page.getByRole("menuitem", { name: "Script options" }).click(); await page.waitForTimeout(1500);
  await measure("Script options: strictness", () => page.getByRole("radio", { name: "The meaning" }).click());
  await page.keyboard.press("Escape"); await page.waitForTimeout(1500);
  await page.locator("#tabs .tab").first().dblclick();
  await page.waitForSelector("#tabs input");
  await page.fill("#tabs input", "Renamed");
  await measure("rename a tab", () => page.keyboard.press("Enter"));
  await page.evaluate(() => { const s = window.idbStats; s.transactions = 0; s.getAll = 0; });
  await page.waitForTimeout(5000);
  const idle = await page.evaluate(() => ({ ...window.idbStats }));
  console.log(`${"idle, 5 s".padEnd(28)} ${String(idle.transactions).padStart(4)} transactions ${String(idle.getAll).padStart(5)} getAll`);
  await browser.close();
});
