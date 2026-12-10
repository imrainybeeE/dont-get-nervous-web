// Settings keeps one column: every control, note, preview and card in a section shares one width. Custom theme names
// show in full beside their four actions. #/settings/rehearsal/speech opens Rehearsal scrolled to Speech recognition
// with focus on its control; #/settings/rehearsal opens at the top as before.
// Usage: node app/scripts/wire/settings-layout.mjs [chromium|webkit]   (PORT=<port> reuses a running dev server)
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const { chromium, webkit } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
let failed = 0;
const ok = (name, pass, detail) => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${name}${pass || detail === undefined ? "" : "  " + JSON.stringify(detail)}`); };
const go = (page, hash) => page.evaluate(hash => { location.hash = hash; }, hash);

async function run(base) {
  const browser = await engine.launch(launchOptions(engine));
  try {
    for (const [label, viewport] of [["laptop", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }]]) {
      const page = await browser.newPage({ viewport });
      const errors = [];
      page.on("pageerror", e => errors.push(e.message));
      await page.goto(base + "?demo");
      await page.waitForSelector("#script p", { timeout: 60000 });

      if (label === "laptop") {
        await go(page, "#/settings/appearance");
        await page.getByRole("button", { name: /Duplicate Night/ }).first().click();
        await page.waitForTimeout(300);
        await page.getByRole("button", { name: /Duplicate Night \(copy\)/ }).first().click();
        await page.waitForTimeout(300);
        const cut = await page.evaluate(() => [...document.querySelectorAll(".settings-theme-card[data-custom='true'] .settings-theme-name")]
          .filter(name => [...name.children].some(part => part.scrollWidth > part.clientWidth + 1 || part.scrollHeight > part.clientHeight + 1)).map(name => name.textContent));
        ok(`${label}: custom theme names show in full beside their actions`, cut.length === 0, cut);
        for (const section of ["appearance", "rehearsal", "ai", "new-scripts", "recordings", "account"]) {
          await go(page, `#/settings/${section}`);
          await page.waitForTimeout(500);
          const widths = await page.evaluate(() => {
            const content = document.querySelector(".settings-content");
            const inner = content.getBoundingClientRect().width - parseFloat(getComputedStyle(content).paddingLeft) - parseFloat(getComputedStyle(content).paddingRight);
            // Every control, note, preview and card is a block of the column, so all share its width (inside a card, the card's).
            const blocks = [...content.querySelectorAll(".dgn-segmented, .dgn-slider, .settings-script-sample, .settings-ai-card, .settings-theme-grid, .settings-scheme-cards, .settings-effect, .settings-note, .settings-lede, .settings-key, .settings-choices")]
              .filter(el => !el.parentElement.closest(".settings-ai-card"))
              .map(el => [el.className.split(" ")[0], Math.round(el.getBoundingClientRect().width)]).filter(([, w]) => w > 0);
            return { inner: Math.round(inner), off: blocks.filter(([, w]) => Math.abs(w - inner) > 1), count: blocks.length };
          });
          ok(`${label}: ${section} keeps one column (${widths.inner} px)`, widths.count > 0 && widths.off.length === 0, widths);
        }
      }

      if (label === "laptop") {
        // A file that isn't a backup says so under Restore a backup, not in a toast over the buttons below.
        const folder = mkdtempSync(join(tmpdir(), "dgn-restore-")), bogus = join(folder, "not-a-backup.json");
        writeFileSync(bogus, JSON.stringify({ hello: "world" }));
        await go(page, "#/settings/account");
        await page.waitForTimeout(700);
        // A notice under the resting pointer waits for it to leave; the earlier "Made …" notice must go first.
        await page.mouse.move(1, 1);
        await page.waitForFunction(() => !document.querySelector(".dgn-toast"), null, { timeout: 15000 });
        await page.locator(".settings-content input[type='file']").last().setInputFiles(bogus);
        await page.waitForTimeout(800);
        rmSync(folder, { recursive: true, force: true });
        const restore = await page.evaluate(() => {
          const button = [...document.querySelectorAll(".settings-content button")].find(b => b.textContent === "Restore a backup");
          const note = button?.closest("section")?.querySelector("[role='alert']");
          return { note: note?.textContent ?? null, below: !!note && note.getBoundingClientRect().top >= button.getBoundingClientRect().bottom, toasts: document.querySelectorAll(".dgn-toast").length };
        });
        ok(`${label}: a wrong restore file is explained under its button, with no toast`, !!restore.note && restore.below && restore.toasts === 0, restore);
      }

      await go(page, "#/");
      await page.waitForSelector("#script p");
      await page.waitForTimeout(500);
      await go(page, "#/settings/rehearsal/speech");
      await page.waitForTimeout(900);
      const deep = await page.evaluate(() => {
        const view = document.querySelector(".settings-scroll"), heading = document.querySelector("#settings-speech-heading");
        if (!view || !heading) return { missing: true };
        const active = document.activeElement;
        const section = heading.closest("section").getBoundingClientRect(), frame = view.getBoundingClientRect();
        return { top: Math.round(heading.getBoundingClientRect().top - frame.top), scrolled: Math.round(view.scrollTop),
          end: view.scrollTop >= view.scrollHeight - view.clientHeight - 1, inView: section.top >= frame.top && section.bottom <= frame.bottom,
          focus: !!active?.closest("[data-setting='speech']"), focused: active?.outerHTML.slice(0, 80),
          current: document.querySelector(".settings-nav a[aria-current='page']")?.textContent ?? document.querySelector(".settings-breadcrumb h1")?.textContent };
      });
      ok(`${label}: the speech link opens Rehearsal scrolled to Speech recognition, all of it in view`, deep.current === "Rehearsal" && deep.scrolled > 0 && deep.inView && (deep.top < 60 || deep.end), deep);
      ok(`${label}: focus is on the Speech recognition setting`, deep.focus, deep);
      await page.getByRole("button", { name: "Close settings" }).click();
      await page.waitForTimeout(800);
      await go(page, "#/settings/rehearsal");
      await page.waitForTimeout(900);
      const plain = await page.evaluate(() => ({ scrolled: document.querySelector(".settings-scroll").scrollTop, focus: !!document.activeElement?.closest("[data-setting]") }));
      ok(`${label}: #/settings/rehearsal still opens at the top`, plain.scrolled === 0 && !plain.focus, plain);
      ok(`${label}: no page errors`, errors.length === 0, errors);
      await page.close();
    }
  } finally {
    await browser.close();
  }
}

if (process.env.PORT) await run(`http://127.0.0.1:${process.env.PORT}/`);
else await withApp(run);
process.exit(failed ? 1 : 0);
