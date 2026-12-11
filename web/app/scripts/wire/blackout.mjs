// Blackout: R starts over (the first take is thrown away, a new one starts in the dark); leaving opens the report,
// and only the take that was finished is kept, named as a Blackout take in its report and in Takes, with or without a
// target time.
// Usage: node app/scripts/wire/blackout.mjs [chromium|webkit]   (starts its own dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const require = createRequire(new URL("../../../package.json", import.meta.url));
const { chromium, webkit } = require("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
let failed = 0;
await withApp(async base => {
const browser = await engine.launch(launchOptions(engine));
for (const timed of [false, true]) {
const page = await browser.newPage({ viewport: { width: Number(process.env.W ?? 1440), height: Number(process.env.H ?? 900) }, colorScheme: process.env.DARK ? "dark" : "light" });
const errors = [];
page.on("pageerror", e => errors.push(e.message));
page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
const ok = (label, pass, detail = "") => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${label}${detail ? "  " + detail : ""}`); };
await page.goto(base + "?demo");
await page.waitForSelector("#script p", { timeout: 15000 });
await page.waitForTimeout(800);
if (timed) {
  console.log("-- with a target time");
  await page.evaluate(async () => {
    const { Backend } = await import("/src/backend/Backend.ts");
    const backend = await Backend.open();
    try {
      const tab = decodeURIComponent(location.hash).match(/[0-9A-F-]{36}$/i)?.[0] ?? (await backend.documents.list())[0].tabs[0].script.id;
      await backend.scripts.setTargetDuration(90, tab);
    } finally { backend.close(); }
  });
  await page.reload(); await page.waitForSelector("#script p", { timeout: 15000 }); await page.waitForTimeout(800);
}

await page.keyboard.press("b");
await page.waitForSelector(".bo-scene", { timeout: 5000 });
await page.waitForTimeout(3500);
const first = await page.evaluate(() => document.querySelector(".bo-scene")?.textContent?.trim() ?? "");
ok("Blackout hears the first take", first.split("Exit")[0].length > 0, first.slice(0, 60));
ok("Start over is offered", await page.locator(".bo-scene button", { hasText: "Start over" }).count() > 0);
await page.keyboard.press("r");
await page.waitForTimeout(1200);
const restarted = await page.evaluate(() => document.querySelector(".bo-scene")?.textContent?.trim() ?? "");
const spoken = text => text.split("Exit")[0].length;
ok("R starts over in the dark", !!(await page.$(".bo-scene")) && spoken(restarted) < spoken(first), `${spoken(first)} → ${spoken(restarted)} characters on the line`);
await page.waitForTimeout(3000);
const second = await page.evaluate(() => document.querySelector(".bo-scene")?.textContent?.trim().slice(0, 60) ?? "");
ok("the new take is heard", second.length > 0, second);
await page.keyboard.press("Escape");
await page.waitForFunction(() => !document.querySelector(".bo-scene"), null, { timeout: 6000 }).catch(() => {});
await page.waitForTimeout(1500);
const report = await page.evaluate(() => { const s = document.querySelector(".report-sheet"); return s && !s.hidden && !s.inert ? s.textContent.replace(/\s+/g, " ").slice(0, 80) : null; });
ok("leaving opens the report of the new take", /Take 1/.test(report ?? ""), report ?? "");
ok("the report says it was a Blackout take", /Take 1\s*Blackout/.test(report ?? ""), report ?? "");
ok("its report offers Blackout again", await page.locator(".report-sheet .report-rehearse").innerText() === "Blackout again");
await page.keyboard.press("Escape"); await page.waitForTimeout(500);
await page.click("#more"); await page.waitForTimeout(300);
await page.getByRole("menuitem", { name: "Takes" }).click(); await page.waitForTimeout(800);
const takes = await page.locator(".slab-sheet .sheet-row").count();
ok("only one take was kept", takes === 1, String(takes));
const row = await page.locator(".slab-sheet .sheet-row").first().innerText();
ok("Takes lists it as Blackout, not a run", /Blackout/.test(row) && !/· Run/.test(row), row.replace(/\s+/g, " "));
// Left at once, while the room is still dimming: no take, but a word, and focus stays in the page.
await page.keyboard.press("Escape"); await page.waitForTimeout(500);
await page.keyboard.press("b");
await page.waitForSelector(".bo-scene", { timeout: 5000 });
await page.keyboard.press("Escape");
await page.waitForFunction(() => !document.querySelector(".bo-scene"), null, { timeout: 6000 }).catch(() => {});
await page.waitForTimeout(800);
const quick = await page.evaluate(() => ({ toast: document.querySelector("#toast")?.textContent ?? "", focus: document.activeElement === document.body ? "BODY" : document.activeElement?.id || document.activeElement?.tagName }));
ok("leaving Blackout at once says nothing was kept", /Nothing was heard/.test(quick.toast), quick.toast);
ok("and focus isn't dropped to the page", quick.focus !== "BODY", quick.focus);
if (timed) {
  const mode = await page.evaluate(async () => {
    const { Backend } = await import("/src/backend/Backend.ts");
    const backend = await Backend.open();
    try {
      const tab = decodeURIComponent(location.hash).match(/[0-9A-F-]{36}$/i)?.[0] ?? (await backend.documents.list())[0].tabs[0].script.id;
      return (await backend.takeLibrary(true).takes.takes(tab))[0]?.mode;
    } finally { backend.close(); }
  });
  ok("it was kept as a timed Blackout run", mode?.kind === "timed" && mode.blackout === true, JSON.stringify(mode));
}
ok("no page errors", errors.length === 0, JSON.stringify(errors));
await page.close();
}
await browser.close();
});
console.log(failed ? `${failed} failed` : "all passed");
process.exitCode = failed ? 1 : 0;
