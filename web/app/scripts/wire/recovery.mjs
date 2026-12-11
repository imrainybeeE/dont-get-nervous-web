// Interrupted-take recovery: a take journal left behind (as after a crash) is offered on the next open.
// Keep saves it and offers its report; Throw it away waits behind Undo, then discards for good.
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { launchOptions } from "../browsers.mjs";
const require = createRequire(new URL("../../../package.json", import.meta.url));
const { chromium, webkit } = require("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
const out = process.env.SHOTS ?? "";
const name = process.argv[2] ?? "chromium";
const base = `http://127.0.0.1:${process.env.PORT ?? 5420}`;
const core = fileURLToPath(new URL("../../../src/", import.meta.url));
const browser = await engine.launch(launchOptions(engine));
const page = await browser.newPage({ viewport: { width: Number(process.env.W ?? 1440), height: Number(process.env.H ?? 900) }, colorScheme: process.env.DARK ? "dark" : "light" });
const errors = [];
page.on("pageerror", e => errors.push(e.message));
page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
const ok = (label, pass, detail = "") => console.log(`${pass ? "ok  " : "FAIL"} ${label}${detail ? "  " + detail : ""}`);
const notice = () => page.evaluate(() => document.querySelector(".recovery")?.textContent?.replace(/\s+/g, " ") ?? null);

/** Leaves a take journal behind for the open tab, the way a crash mid-take would. */
async function interruptTake() {
  await page.evaluate(async core => {
    const scriptID = location.hash.split("/")[3];
    const { Backend } = await import("/src/backend/Backend.ts");
    const { LocalRehearsalCheckpointStore } = await import("/@fs" + core + "Rehearsal/index.ts");
    const { TakeMode } = await import("/@fs" + core + "RehearsalAnalysis/index.ts");
    const backend = await Backend.open();
    try {
      const session = await backend.createRehearsalSession(scriptID, TakeMode.fullRun, { demo: true, demoSpeed: 40 });
      await session.start();
      await new Promise(resolve => setTimeout(resolve, 300));
      const { recordingSegments: _, ...result } = await session.finish();
      await new LocalRehearsalCheckpointStore(indexedDB).save({
        version: 1, takeID: result.take.id, phase: "interrupted", cursor: 0, result,
        recordingFileName: undefined, recordingStretches: 0, finishedRecordingParts: undefined,
      });
    } finally { backend.close(); }
  }, core);
  await page.reload();
  await page.waitForSelector("#script p", { timeout: 15000 });
  await page.waitForTimeout(800);
}

// ?demo seeds the demo speech once; the rest runs out of demo mode, where kept takes and Takes share the real library.
await page.goto(`${base}/?demo`);
await page.waitForSelector("#script p", { timeout: 15000 });
const docHash = await page.evaluate(() => location.hash);
await page.goto(`${base}/${docHash}`);
await page.waitForSelector("#script p", { timeout: 15000 });
await page.waitForTimeout(800);
ok("no notice without an interrupted take", (await notice()) === null);

await interruptTake();
let text = await notice();
ok("an interrupted take is offered on the next open", /cut off/.test(text ?? "") && /Main pitch/.test(text ?? ""), text ?? "");
if (out) await page.screenshot({ path: `${out}/recovery-${name}.png` });
await page.getByRole("button", { name: "Keep it" }).click();
await page.waitForFunction(() => !document.querySelector(".recovery"), null, { timeout: 8000 }).catch(() => {});
ok("Keep it saves and the notice goes", (await notice()) === null);
ok("the toast offers the report", /Take kept/.test(await page.textContent("#toast") ?? ""));
await page.getByRole("button", { name: "See report" }).click();
await page.waitForTimeout(900);
const report = await page.evaluate(() => { const s = document.querySelector(".report-sheet"); return s && !s.hidden && !s.inert ? s.textContent.replace(/\s+/g, " ").slice(0, 120) : null; });
ok("See report opens the kept take", /You said/.test(report ?? ""), report ?? "");
await page.keyboard.press("Escape"); await page.waitForTimeout(500);

await interruptTake();
await page.getByRole("button", { name: "Throw it away" }).click();
await page.waitForTimeout(300);
ok("Throw it away hides it behind Undo", (await notice()) === null && /thrown away/.test(await page.textContent("#toast") ?? ""));
await page.locator("#toast .toast-action", { hasText: "Undo" }).click();
await page.waitForTimeout(300);
ok("Undo brings it back", /cut off/.test((await notice()) ?? ""));
await page.getByRole("button", { name: "Throw it away" }).click();
await page.waitForTimeout(7000);
await page.reload(); await page.waitForSelector("#script p"); await page.waitForTimeout(800);
ok("after the Undo window it is gone for good", (await notice()) === null);
await page.click("#more"); await page.waitForTimeout(300);
await page.getByRole("menuitem", { name: "Takes" }).click(); await page.waitForTimeout(800);
const takes = await page.locator(".slab-sheet .sheet-row").count();
ok("only the kept take is in Takes", takes === 1, String(takes));
const row = await page.locator(".slab-sheet .sheet-row").first().textContent();
ok("its row shows no 0:00 for the time it never recorded", !/0:00/.test(row ?? ""), row ?? "");
ok("no page errors", errors.length === 0, JSON.stringify(errors));
await browser.close();
