// A segmented choice never leaves one option alone on a row: Drill's "Clean runs in a row" and every choice in Settings,
// at 320 and 390 px wide and on a laptop. Usage: node app/scripts/wire/segmented-fit.mjs [chromium|webkit]
// (PORT=<port> reuses a running dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const { chromium, webkit } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
let failed = 0;
const ok = (name, pass, detail) => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${name}${pass || detail === undefined ? "" : "  " + JSON.stringify(detail)}`); };

// For each visible segmented control: its legend and the number of options on each row.
const rows = page => page.evaluate(() => [...document.querySelectorAll(".dgn-segmented")].filter(field => field.getClientRects().length).map(field => {
  const tops = new Map();
  for (const option of field.querySelectorAll(".dgn-segment")) {
    const top = Math.round(option.getBoundingClientRect().top);
    tops.set(top, (tops.get(top) ?? 0) + 1);
  }
  const options = field.querySelector(".dgn-segmented-options").getBoundingClientRect(), room = field.getBoundingClientRect();
  return { label: field.querySelector("legend")?.textContent, rows: [...tops.values()], inside: options.right <= room.right + 1 && options.left >= room.left - 1 };
}));
const alone = control => control.rows.length > 1 && control.rows.some(count => count === 1) && control.rows.some(count => count > 1);

async function run(base) {
  const browser = await engine.launch(launchOptions(engine));
  try {
    for (const [width, height] of [[320, 568], [390, 844], [1440, 900]]) {
      const page = await browser.newPage({ viewport: { width, height }, hasTouch: width < 700 });
      const errors = [];
      page.on("pageerror", e => errors.push(e.message));
      await page.goto(base + "?demo");
      await page.waitForSelector("#script p", { timeout: 60000 });
      await page.waitForTimeout(600);
      await page.getByRole("button", { name: "More" }).click();
      await page.getByRole("menuitem", { name: /Drill a part/ }).click();
      await page.waitForTimeout(900);
      const drill = (await rows(page)).find(control => control.label === "Clean runs in a row");
      ok(`${width}px: Drill's clean runs never leave one option alone`, !!drill && !alone(drill), drill);
      ok(`${width}px: Drill's clean runs stay inside the footer`, !!drill?.inside, drill);
      for (const section of ["appearance", "rehearsal", "ai", "new-scripts", "recordings"]) {
        await page.goto(base + `#/settings/${section}`);
        await page.waitForSelector(".settings-content", { timeout: 15000 });
        await page.waitForTimeout(400);
        for (const control of await rows(page)) {
          ok(`${width}px: Settings ${section}, "${control.label}" never leaves one option alone`, !alone(control), control);
          ok(`${width}px: Settings ${section}, "${control.label}" stays in its column`, control.inside, control);
        }
      }
      ok(`${width}px: no page errors`, errors.length === 0, errors);
      await page.close();
    }
  } finally {
    await browser.close();
  }
}

if (process.env.PORT) await run(`http://127.0.0.1:${process.env.PORT}/`);
else await withApp(run);
process.exit(failed ? 1 : 0);
