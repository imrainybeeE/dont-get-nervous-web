// Recently deleted: each item can be deleted for good after a confirmation that focuses Cancel; Cancel keeps it;
// deleting it for good empties the row and its old link, and it stays gone after a reload.
// Usage: node app/scripts/wire/deleted-for-good.mjs [chromium|webkit] [shots folder]   (starts its own dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const { chromium, webkit } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
const shots = process.argv[3];
let failed = 0;
const ok = (name, pass, detail = "") => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${name}${detail === "" ? "" : "  " + JSON.stringify(detail)}`); };

await withApp(async base => {
  const browser = await engine.launch(launchOptions(engine));
  for (const { label, viewport, scheme } of [{ label: "laptop", viewport: { width: 1440, height: 900 }, scheme: "light" },
    { label: "phone", viewport: { width: 390, height: 844 }, scheme: "dark" }]) {
    const page = await browser.newPage({ viewport, colorScheme: scheme, hasTouch: label === "phone" });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.goto(base + "#/home");
    await page.waitForSelector("#account", { timeout: 20000 });
    const gone = await page.evaluate(async () => {
      const { Backend } = await import("/src/backend/Backend.ts");
      const backend = await Backend.open();
      try {
        await backend.documents.create({ title: "Keep me", body: "Good morning, judges.", language: "en" });
        const doc = await backend.documents.create({ title: "Science fair pitch for the regional round", body: "Selamat pagi semua.", language: "ms" });
        await backend.documents.deleteDocument(doc.id);
        return `#/doc/${doc.id}/${doc.tabs[0].script.id}`;
      } finally { backend.close(); }
    });
    await page.reload(); await page.waitForSelector("#account", { timeout: 20000 }); await page.waitForTimeout(800);
    await page.getByRole("button", { name: /Recently deleted/ }).click(); await page.waitForTimeout(600);
    // Closed by its button, the sheet gives focus back to what opened it (Safari never focused that tapped button).
    await page.locator("dialog[open]").getByRole("button", { name: "Close" }).click(); await page.waitForTimeout(1500);
    ok(`${label}: its Close button closes it`, await page.locator("dialog[open]").count() === 0);
    ok(`${label}: closing it gives focus back to Recently deleted`, await page.evaluate(() => /Recently deleted/.test(document.activeElement?.textContent ?? "")),
      await page.evaluate(() => document.activeElement?.textContent?.slice(0, 40) || document.activeElement?.tagName));
    await page.getByRole("button", { name: /Recently deleted/ }).click(); await page.waitForTimeout(600);
    const sheet = page.locator(".deleted-content").filter({ has: page.locator("#deleted-heading") });
    ok(`${label}: the sheet says when things go for good`, /deleted for good 30 days after you deleted it/.test(await sheet.innerText()));
    const trash = page.getByRole("button", { name: "Delete “Science fair pitch for the regional round” for good" });
    const row = await page.locator(".deleted-list li").first().boundingBox();
    const fits = await page.evaluate(() => [...document.querySelectorAll(".deleted-list li > *")].every(el => el.getBoundingClientRect().right <= innerWidth));
    ok(`${label}: the row keeps its title (up to two lines), Restore and delete side by side`, !!row && row.height < 100 && fits, row);

    await trash.click(); await page.waitForTimeout(400);
    const dialog = await page.evaluate(() => ({ title: document.querySelector(".dgn-dialog[open] h2")?.textContent, focus: document.activeElement?.textContent?.trim() }));
    ok(`${label}: deleting asks first, with Cancel focused`, /for good\?$/.test(dialog.title ?? "") && dialog.focus === "Cancel", dialog);
    if (shots) await page.screenshot({ path: `${shots}/deleted-confirm-${engine.name()}-${label}.png` });
    await page.keyboard.press("Escape"); await page.waitForTimeout(400);
    ok(`${label}: Escape keeps it`, await trash.count() === 1 && await page.evaluate(() => !document.querySelector(".dgn-dialog[open]")));

    await trash.click(); await page.waitForTimeout(400);
    await page.getByRole("button", { name: "Delete for good", exact: true }).click(); await page.waitForTimeout(800);
    const after = await page.evaluate(() => ({ text: document.getElementById("deleted-heading")?.parentElement?.textContent ?? "", focus: document.activeElement?.id }));
    ok(`${label}: the row leaves and focus returns to the heading`, !/Science fair pitch/.test(after.text) && /Nothing here/.test(after.text) && after.focus === "deleted-heading", after);
    // Emptied, its link is gone; closing it puts focus on New speech, not the page.
    await page.keyboard.press("Escape"); await page.waitForTimeout(1500);
    ok(`${label}: closing the emptied list puts focus on New speech`, await page.evaluate(() => !!document.activeElement?.closest(".home-new")),
      await page.evaluate(() => document.activeElement?.className || document.activeElement?.tagName));
    if (shots) await page.screenshot({ path: `${shots}/deleted-empty-${engine.name()}-${label}.png` });

    await page.goto(base + gone); await page.waitForTimeout(1500);
    ok(`${label}: its old link no longer offers Restore`, await page.getByRole("button", { name: "Restore" }).count() === 0);
    await page.goto(base + "#/home"); await page.reload(); await page.waitForSelector("#account", { timeout: 20000 }); await page.waitForTimeout(800);
    ok(`${label}: after a reload, Recently deleted is no longer offered`, await page.getByRole("button", { name: /Recently deleted/ }).count() === 0);
    ok(`${label}: no page errors`, errors.length === 0, errors);
    await page.close();
  }
  await browser.close();
});
console.log(failed ? `${failed} failed` : "all passed");
process.exitCode = failed ? 1 : 0;
