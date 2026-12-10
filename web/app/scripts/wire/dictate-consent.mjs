// Dictation in a browser without on-device speech (WebKit) asks the online-speech question in the New speech sheet,
// with Allow and Don't allow, and keeps the answer as the device's speech choice (Settings → Rehearsal shows it).
// Usage: node app/scripts/wire/dictate-consent.mjs webkit   (PORT=<port> reuses a running dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const { chromium, webkit } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
const engine = process.argv[2] === "chromium" ? chromium : webkit;
let failed = 0;
const ok = (name, pass, detail) => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${name}${pass || detail === undefined ? "" : "  " + JSON.stringify(detail)}`); };
const question = /can only recognise speech online.*Allow it\?/;

async function run(base) {
  const browser = await engine.launch(launchOptions(engine));
  try {
    for (const answer of ["Don't allow", "Allow"]) {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const errors = [];
      page.on("pageerror", e => errors.push(e.message));
      await page.goto(base + "#/home");
      await page.getByRole("button", { name: "New speech" }).first().click();
      await page.getByRole("button", { name: "Dictate" }).click();
      await page.getByRole("button", { name: "Start dictating" }).click();
      const asked = page.getByRole("alert").filter({ hasText: question });
      await page.getByRole("alert").first().waitFor({ timeout: 10000 }).catch(() => {});
      if (!(await asked.count())) {
        const linkOut = await page.getByRole("button", { name: "Speech settings" }).count();
        if (linkOut) ok("the question is asked in the sheet", false, await page.getByRole("alert").first().innerText());
        else console.log("skip  this browser recognises speech on the device; no question to ask");
        await page.close();
        continue;
      }
      ok(`the question is asked in the sheet (${answer})`, await asked.getByRole("button", { name: "Allow", exact: true }).isVisible() &&
        await asked.getByRole("button", { name: "Don't allow" }).isVisible());
      ok("no link out of the sheet is offered for it", !(await page.getByRole("button", { name: "Speech settings" }).count()));
      await asked.getByRole("button", { name: answer, exact: true }).click();
      await page.waitForTimeout(800);
      ok(`after ${answer}, the question is gone`, !(await page.getByRole("alert").filter({ hasText: question }).count()));
      if (answer === "Don't allow") ok("after Don't allow, the sheet says why dictation can't start and how to change it",
        await page.getByRole("button", { name: "Speech settings" }).isVisible());
      await page.goto(base + "#/settings/rehearsal");
      await page.waitForSelector(".settings-content", { timeout: 15000 });
      const chosen = await page.locator('.settings-content input[type="radio"]:checked + span').allTextContents();
      const setting = answer === "Allow" ? "Online" : "This device only";
      ok(`Settings keeps the answer: ${setting}`, chosen.some(text => text.trim() === setting), chosen);
      ok("no page errors", errors.length === 0, errors);
      await page.close();
    }
  } finally {
    await browser.close();
  }
}

if (process.env.PORT) await run(`http://127.0.0.1:${process.env.PORT}/`);
else await withApp(run);
process.exit(failed ? 1 : 0);
