// Create theme and Edit theme open with the whole name selected, so typing replaces it instead of adding to it.
// Usage: node app/scripts/wire/theme-name.mjs [chromium|webkit]   (PORT=<port> reuses a running dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const { chromium, webkit } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
let failed = 0;
const ok = (name, pass, detail) => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${name}${pass || detail === undefined ? "" : "  " + JSON.stringify(detail)}`); };

async function run(base) {
  const browser = await engine.launch(launchOptions(engine));
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
    await page.goto(base + "#/settings/appearance");
    const name = page.getByRole("textbox", { name: "Name" });
    const selection = () => name.evaluate(input => ({ value: input.value, start: input.selectionStart, end: input.selectionEnd, focused: input === document.activeElement }));

    await page.getByRole("button", { name: "Create theme" }).click();
    await name.waitFor();
    await page.waitForTimeout(500);
    const created = await selection();
    ok("Create theme: Name has focus", created.focused, created);
    ok("Create theme: the pre-filled name is selected", created.value.length > 0 && created.start === 0 && created.end === created.value.length, created);
    await page.keyboard.type("Lagoon");
    ok("typing replaces the pre-filled name", await name.inputValue() === "Lagoon", await name.inputValue());
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.waitForTimeout(900);

    await page.getByRole("button", { name: "Edit Lagoon" }).click();
    await name.waitFor();
    await page.waitForTimeout(500);
    const edited = await selection();
    ok("Edit theme: the name is selected", edited.value === "Lagoon" && edited.start === 0 && edited.end === edited.value.length, edited);
    ok("no page errors", errors.length === 0, errors);
  } finally {
    await browser.close();
  }
}

if (process.env.PORT) await run(`http://127.0.0.1:${process.env.PORT}/`);
else await withApp(run);
process.exit(failed ? 1 : 0);
