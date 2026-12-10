// Settings → Appearance → Create theme at 1440×900, light and dark: the editor opens at its top with focus in Name,
// Cancel and Save stay in view when contrast problems are listed, and the panel is solid. Adding the same theme file
// twice names the second copy "… 2"; a file that isn't a theme is said by Add theme; closing with changes asks first.
// Usage: node app/scripts/wire/theme-editor.mjs [chromium|webkit]   (PORT=<port> reuses a running dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const { chromium, webkit } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
const engineName = process.argv[2] === "webkit" ? "webkit" : "chromium";
const engine = engineName === "webkit" ? webkit : chromium;
let failed = 0;
const ok = (name, pass, detail) => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${name}${pass || detail === undefined ? "" : "  " + JSON.stringify(detail)}`); };

// In view and not covered: the element at its centre is the element itself or inside it.
const visible = locator => locator.evaluate(element => {
  const r = element.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth && !!hit && (hit === element || element.contains(hit));
});

async function run(base) {
  const browser = await engine.launch(launchOptions(engine));
  try {
    for (const scheme of ["light", "dark"]) {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: scheme });
      const errors = [];
      page.on("pageerror", e => errors.push(e.message));
      await page.goto(base + "#/settings/appearance");
      await page.getByRole("button", { name: "Create theme" }).click();
      await page.waitForTimeout(900);
      const name = page.getByRole("textbox", { name: "Name" });
      const heading = page.getByRole("heading", { name: "New theme" });
      ok(`${scheme}: the title and Name are in view`, await visible(heading) && await visible(name));
      ok(`${scheme}: focus starts in Name`, await name.evaluate(element => element === document.activeElement));
      const save = page.getByRole("button", { name: "Save", exact: true }), cancel = page.getByRole("button", { name: "Cancel", exact: true });
      ok(`${scheme}: Cancel and Save are in view`, await visible(cancel) && await visible(save));
      const panel = await heading.evaluate(element => {
        let node = element.parentElement;
        while (node && getComputedStyle(node).backgroundColor.replace(/\s/g, "").match(/rgba?\(0,0,0,0\)|transparent/)) node = node.parentElement;
        return node ? getComputedStyle(node).backgroundColor : "none";
      });
      ok(`${scheme}: the panel is solid`, !/rgba?\([^)]*,\s*0?\.\d+\)|\/\s*0?\.\d+/.test(panel), panel);
      await page.getByLabel("Light Background", { exact: true }).fill("#1b2620");
      await page.getByLabel("Dark Background", { exact: true }).fill("#ebf0ea");
      await page.waitForTimeout(300);
      ok(`${scheme}: contrast problems are named`, await page.getByText(/Light: .* needs 4\.5:1/).first().isVisible());
      ok(`${scheme}: with problems listed, Cancel and Save are still in view`, await visible(cancel) && await visible(save));
      ok(`${scheme}: Save waits until the colours are readable`, await save.isDisabled());
      await cancel.click();
      await page.waitForTimeout(500);
      ok(`${scheme}: Cancel with changes asks first`, await page.getByRole("heading", { name: "Discard this theme?" }).count() === 1);
      await page.getByRole("button", { name: "Discard" }).click();
      await page.waitForTimeout(900);
      ok(`${scheme}: Discard closes the editor`, !(await heading.count()));
      ok(`${scheme}: no page errors`, errors.length === 0, errors);
      await page.close();
    }
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(base + "#/settings/appearance");
    await page.getByRole("button", { name: "Add theme" }).waitFor();
    const file = { name: "My orange.theme.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ format: "dgn-theme", version: 3, name: "My orange",
      light: { desk: "#ece6e0", slab: "#faf7f3", ink: "#2a1d14", ink2: "#56473b", ink3: "#6b5a4c", controlEdge: "#776655", accent: "#a2450f", accentInk: "#ffffff", said: "#2a1d14", live: "#a2450f", wrong: "#b3202d", skipped: "#6b5a4c", cue: "#6b5a4c" },
      dark: { desk: "#1a120d", slab: "#261b14", ink: "#f3e9e1", ink2: "#cdbcae", ink3: "#a8968a", controlEdge: "#968476", accent: "#ff9a5c", accentInk: "#2a1306", said: "#f3e9e1", live: "#ff9a5c", wrong: "#ff7a82", skipped: "#a8968a", cue: "#a8968a" } })) };
    for (let i = 0; i < 2; i++) {
      await page.locator('.settings-header-actions input[type="file"]').setInputFiles(file);
      await page.waitForTimeout(300);
    }
    const names = await page.locator(".settings-theme-name").allTextContents();
    ok("the same file added twice makes My orange and My orange 2", names.includes("My orange") && names.includes("My orange 2"), names);

    // A file that isn't a theme is said under Add theme, with a way out, not in a notice at the foot of the screen.
    await page.locator('.settings-header-actions input[type="file"]').setInputFiles({ name: "notes.json", mimeType: "application/json", buffer: Buffer.from('{"hello":"world"}') });
    await page.waitForTimeout(400);
    const bad = await page.evaluate(() => {
      const note = document.querySelector(".settings-add-error"), add = [...document.querySelectorAll("button")].find(b => b.textContent === "Add theme");
      return { text: note?.textContent ?? null, near: !!note && !!add && note.getBoundingClientRect().top - add.getBoundingClientRect().bottom < 80, toasts: document.querySelectorAll(".dgn-toast").length };
    });
    ok("a file that isn't a theme is said by Add theme, with a way out", /isn't a theme\. Choose one saved with Export/.test(bad.text ?? "") && bad.near && bad.toasts === 0, bad);

    // Closing the editor with changes asks first; Cancel in that question keeps the editor and the change.
    await page.getByRole("button", { name: "Edit My orange", exact: true }).click();
    await page.waitForSelector("#theme-editor-heading"); await page.waitForTimeout(600);
    await page.getByLabel("Name").fill("My orange sunset");
    await page.keyboard.press("Escape"); await page.waitForTimeout(500);
    ok("closing the editor with changes asks before throwing them away", await page.getByRole("heading", { name: "Discard your changes?" }).count() === 1);
    await page.locator(".dgn-dialog").getByRole("button", { name: "Cancel" }).click(); await page.waitForTimeout(500);
    ok("Cancel keeps the editor and the change", await page.getByLabel("Name").inputValue() === "My orange sunset" && await page.getByRole("heading", { name: "Discard your changes?" }).count() === 0);
    await page.locator("dialog[open] .modal-sheet-top").getByRole("button", { name: "Close", exact: true }).click(); await page.waitForTimeout(400);
    await page.getByRole("button", { name: "Discard" }).click(); await page.waitForTimeout(900);
    const kept = await page.locator(".settings-theme-name").allTextContents();
    ok("Discard closes it and the theme keeps its name", (await page.locator("#theme-editor-heading").count()) === 0 && kept.includes("My orange") && !kept.includes("My orange sunset"), kept);
    await page.getByRole("button", { name: "Edit My orange", exact: true }).click();
    await page.waitForSelector("#theme-editor-heading"); await page.waitForTimeout(600);
    await page.keyboard.press("Escape"); await page.waitForTimeout(900);
    ok("with no changes it closes without asking", (await page.locator("#theme-editor-heading").count()) === 0 && await page.getByRole("heading", { name: "Discard your changes?" }).count() === 0);
    await page.close();
  } finally { await browser.close(); }
}

if (process.env.PORT) await run(`http://127.0.0.1:${process.env.PORT}/`);
else await withApp(run);
if (failed) { console.log(`${failed} failed`); process.exitCode = 1; }
