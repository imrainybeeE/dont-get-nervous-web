// Typing that ends where it began leaves edit mode: type a letter, delete it, then Escape (or click away) shows the
// reading view with "Edit script", and it stays that way after a reload.
// Usage: node app/scripts/wire/edit-undone.mjs [chromium|webkit]   (starts its own dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const { chromium, webkit } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
let failed = 0;
const ok = (name, pass, detail = "") => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${name}${detail === "" ? "" : "  " + JSON.stringify(detail)}`); };

await withApp(async base => {
  const browser = await engine.launch(launchOptions(engine));
  for (const leave of ["Escape", "click away"]) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.goto(base + "?demo");
    await page.waitForSelector("#script p", { timeout: 20000 }); await page.waitForTimeout(1000);
    await page.click("#script p");
    await page.waitForSelector(".script-editor-field", { timeout: 5000 });
    await page.keyboard.press("End");
    await page.keyboard.type("x");
    await page.waitForTimeout(900);
    await page.keyboard.press("Backspace");
    await page.waitForTimeout(900);
    if (leave === "Escape") await page.keyboard.press("Escape");
    else await page.mouse.click(1300, 860);
    await page.waitForTimeout(1200);
    const reading = async () => ({ editor: await page.locator(".script-editor-field").count(), edit: await page.getByRole("button", { name: "Edit script" }).count() });
    const now = await reading();
    ok(`${leave}: the tab goes back to reading`, now.editor === 0 && now.edit === 1, now);
    await page.reload(); await page.waitForSelector("#script", { timeout: 20000 }); await page.waitForTimeout(2000);
    const later = await reading();
    ok(`${leave}: and stays reading after a reload`, later.editor === 0 && later.edit === 1, later);
    ok(`${leave}: no page errors`, errors.length === 0, errors);
    await page.close();
  }
  await browser.close();
});
console.log(failed ? `${failed} failed` : "all passed");
process.exitCode = failed ? 1 : 0;
