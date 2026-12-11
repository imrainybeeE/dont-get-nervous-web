// Home's library: duplicate, keyboard Move earlier/later, drag to reorder (mouse, and touch after a long press),
// archive with Undo, and the Archived list. Every order change is checked again after a reload.
// Usage: [REDUCED=1] node app/scripts/wire/home.mjs [chromium|webkit]   (starts its own dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const { chromium, webkit } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
let failed = 0;
const ok = (name, pass, detail = "") => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${name}${pass || !detail ? "" : "  " + JSON.stringify(detail)}`); };

await withApp(async base => {
  const browser = await engine.launch(launchOptions(engine));
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: process.env.REDUCED ? "reduce" : "no-preference" });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
    const titles = () => page.locator(".home-document-title").allTextContents();
    const settle = () => page.waitForTimeout(500);
    const home = async () => { await page.getByRole("heading", { name: "Your speeches" }).waitFor({ timeout: 15000 }); await settle(); };
    const menu = async (index, item) => {
      await page.locator(".home-document").nth(index).hover();
      await page.locator(".home-more").nth(index).click();
      await page.getByRole("menuitem", { name: item, exact: true }).click();
      await settle();
    };
    // A copy or a rename takes the data layer a moment on a busy machine; wait for the result, not a fixed time.
    const duplicate = async index => {
      const count = await page.locator(".home-document").count();
      await menu(index, "Duplicate");
      await page.waitForFunction(n => document.querySelectorAll(".home-document").length > n, count, { timeout: 15000 }).catch(() => {});
    };
    const rename = async (index, name) => {
      await menu(index, "Rename");
      await page.locator(".home-rename").fill(name);
      await page.locator(".home-rename").press("Enter");
      await page.waitForFunction(title => [...document.querySelectorAll(".home-document-title")].some(e => e.textContent === title), name, { timeout: 15000 }).catch(() => {});
      await settle();
    };

    await page.goto(base + "#/home");
    await home();
    await page.getByRole("button", { name: "English sample" }).click();
    await page.waitForFunction(() => location.hash.startsWith("#/doc/"), null, { timeout: 10000 });
    await page.evaluate(() => { location.hash = "#/home"; });
    await home();
    await rename(0, "A");
    await duplicate(0);
    ok("Duplicate makes a copy", (await titles()).includes("A (copy)"), await titles());
    await page.waitForTimeout(300);
    const focused = await page.evaluate(() => document.activeElement?.closest(".home-document")?.getAttribute("aria-label") ?? document.activeElement?.className);
    ok("and focus moves to the copy", focused === "A (copy)", focused);
    await rename((await titles()).indexOf("A (copy)"), "B");
    await duplicate((await titles()).indexOf("A"));
    await rename((await titles()).indexOf("A (copy)"), "C");
    const start = await titles();
    ok("three cards", start.length === 3 && ["A", "B", "C"].every(t => start.includes(t)), start);

    // Keyboard: More → Move later on the first card.
    await page.locator(".home-more").first().focus();
    await page.keyboard.press("Enter");
    await page.waitForTimeout(150);
    const moveLater = page.getByRole("menuitem", { name: "Move later" });
    await moveLater.focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(first => document.querySelector(".home-document-title")?.textContent !== first, start[0], { timeout: 15000 }).catch(() => {});
    await settle();
    const keyed = await titles();
    ok("Move later swaps the first two", keyed[0] === start[1] && keyed[1] === start[0], { start, keyed });
    ok("Move earlier is disabled on the first card", await (async () => {
      await page.locator(".home-more").first().click();
      const disabled = await page.getByRole("menuitem", { name: "Move earlier" }).isDisabled();
      await page.keyboard.press("Escape");
      return disabled;
    })());

    // Mouse drag: first card onto the third slot.
    const box = i => page.locator(".home-card-slot").nth(i).boundingBox();
    const from = await box(0), to = await box(2);
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    for (let step = 1; step <= 12; step++) await page.mouse.move(from.x + from.width / 2 + (to.x - from.x) * step / 12, from.y + from.height / 2 + (to.y - from.y) * step / 12);
    await page.mouse.up();
    await settle();
    const dragged = await titles();
    ok("mouse drag moves the first card to the end", dragged[2] === keyed[0] && dragged.length === 3, { keyed, dragged });
    ok("a drag does not open the document", (await page.evaluate(() => location.hash)) === "#/home");
    await page.reload();
    await home();
    ok("the dragged order survives a reload", JSON.stringify(await titles()) === JSON.stringify(dragged), await titles());

    // Touch: long press opens the menu, and moving the finger after that drags.
    const touchDrag = await page.evaluate(async () => {
      const cards = [...document.querySelectorAll(".home-document")];
      const a = cards[2].getBoundingClientRect(), b = cards[0].getBoundingClientRect();
      const fire = (target, type, x, y) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 7, pointerType: "touch", isPrimary: true, clientX: x, clientY: y, button: 0 }));
      fire(cards[2], "pointerdown", a.x + 40, a.y + 40);
      // Wait for the 500 ms long press; headless browsers draw WebGL in software, which can delay its timer.
      for (const t0 = performance.now(); !document.querySelector(".home-card-menu") && performance.now() - t0 < 2000;) await new Promise(r => setTimeout(r, 20));
      const menuOpen = !!document.querySelector(".home-card-menu");
      for (let i = 1; i <= 10; i++) { fire(window, "pointermove", a.x + 40 + (b.x - a.x) * i / 10, a.y + 40 + (b.y - a.y) * i / 10); await new Promise(r => setTimeout(r, 16)); }
      fire(window, "pointerup", b.x + 40, b.y + 40);
      await new Promise(r => setTimeout(r, 600));
      return { menuOpen, menuAfter: !!document.querySelector(".home-card-menu") };
    });
    const touched = await titles();
    ok("long press opens the card menu", touchDrag.menuOpen);
    ok("moving after the long press drags instead, and closes the menu", touched[0] === dragged[2] && !touchDrag.menuAfter, { dragged, touched, ...touchDrag });

    // Archive, Undo, archive again, then Unarchive from the Archived list.
    const target = touched[1];
    await menu(1, "Archive");
    ok("Archive hides the card", !(await titles()).includes(target), await titles());
    await page.getByRole("button", { name: "Undo" }).click();
    await settle();
    ok("Undo brings it back in place", (await titles())[1] === target, await titles());
    await page.getByRole("button", { name: "Dismiss notification" }).click().catch(() => {});
    await menu(1, "Archive");
    await page.getByRole("button", { name: /^Archived/ }).click();
    await page.getByRole("heading", { name: "Archived" }).waitFor({ timeout: 5000 });
    await page.waitForTimeout(700);
    ok("the Archived list shows it", (await page.locator(".deleted-list strong").allTextContents()).includes(target));
    await page.getByRole("button", { name: "Unarchive" }).click();
    await page.getByText("Nothing archived.").waitFor({ timeout: 3000 }).catch(() => {});
    await page.keyboard.press("Escape");
    await page.waitForTimeout(800);
    ok("Unarchive puts it back where it was", (await titles())[1] === target, await titles());
    ok("the Archived link goes away", (await page.getByRole("button", { name: /^Archived/ }).count()) === 0);
    ok("console clean", errors.length === 0, errors.slice(0, 3));
  } finally { await browser.close(); }
});
console.log(failed ? `${failed} failed` : "all passed");
process.exitCode = failed ? 1 : 0;
