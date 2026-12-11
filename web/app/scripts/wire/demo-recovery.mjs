// A demo take cut off by a reload is offered back on the next open, like a real one, and kept in the demo library
// (never the real one). A demo take that ends normally, or is stopped before a word, leaves nothing to recover.
import { createRequire } from "node:module";
import { launchOptions } from "../browsers.mjs";
const require = createRequire(new URL("../../../package.json", import.meta.url));
const { chromium, webkit } = require("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
const ok = (label, pass, detail = "") => console.log(`${pass ? "ok  " : "FAIL"} ${label}${detail ? "  " + detail : ""}`);
const browser = await engine.launch(launchOptions(engine));
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", e => errors.push(e.message));
page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
const notice = () => page.evaluate(() => document.querySelector(".recovery")?.textContent?.replace(/\s+/g, " ") ?? null);
const takesIn = name => page.evaluate(name => new Promise(resolve => {
  const open = indexedDB.open(name);
  open.onsuccess = () => {
    const db = open.result;
    if (!db.objectStoreNames.contains("take")) { db.close(); resolve(0); return; }
    const count = db.transaction("take").objectStore("take").count();
    count.onsuccess = () => { db.close(); resolve(count.result); };
  };
}), name);
const ready = async () => { await page.waitForSelector("#script p", { timeout: 15000 }); await page.waitForTimeout(1200); };

await page.goto(`http://127.0.0.1:${process.env.PORT ?? 5420}/?demo`);
await ready();
ok("a fresh demo has nothing to recover", (await notice()) === null);

// A take that ends normally is saved and leaves nothing behind.
await page.click("#rehearse");
await page.waitForTimeout(5000);
await page.click("#rehearse");
await page.waitForTimeout(2500);
await page.keyboard.press("Escape");
await page.waitForTimeout(600);
await page.reload(); await ready();
ok("a finished demo take leaves nothing to recover", (await notice()) === null, String(await notice()));

// Stopped before a word: thrown away, nothing to recover.
await page.click("#rehearse");
await page.waitForTimeout(150);
await page.click("#rehearse");
await page.waitForTimeout(2000);
await page.reload(); await ready();
ok("a demo take stopped before a word leaves nothing to recover", (await notice()) === null, String(await notice()));

// Blackout, started over once: the abandoned take is thrown away, the kept one saved; nothing to recover.
await page.keyboard.press("b");
await page.waitForTimeout(3500);
await page.keyboard.press("r");
await page.waitForTimeout(3500);
await page.keyboard.press("Escape");
await page.waitForTimeout(3000);
await page.keyboard.press("Escape");
await page.waitForTimeout(600);
await page.reload(); await ready();
ok("a Blackout take started over leaves nothing to recover", (await notice()) === null, String(await notice()));

// Cut off by a reload mid-take.
const before = await takesIn("dontgetnervous-demo");
await page.click("#rehearse");
await page.waitForTimeout(6000);
await page.reload(); await ready();
await page.waitForTimeout(1500);
ok("a demo take cut off by a reload is offered back", /interrupted|Keep/i.test((await notice()) ?? ""), String(await notice()));
await page.getByRole("button", { name: "Keep it" }).click();
await page.waitForTimeout(1500);
const toast = await page.evaluate(() => document.querySelector("#toast")?.textContent ?? "");
ok("keeping it says so and offers its report", /Take kept/.test(toast) && /See report/.test(toast), toast);
ok("and See report has focus", await page.evaluate(() => document.activeElement?.textContent === "See report"),
  await page.evaluate(() => document.activeElement?.textContent || document.activeElement?.tagName));
await page.locator("#toast").getByRole("button", { name: "See report" }).click();
await page.waitForTimeout(1500);
const report = await page.evaluate(() => { const s = document.querySelector(".report-sheet"); return s && !s.hidden && !s.inert ? s.textContent.replace(/\s+/g, " ") : ""; });
ok("the report opens", /You said/.test(report), report.slice(0, 120));
ok("the take is kept in the demo library", (await takesIn("dontgetnervous-demo")) === before + 1, `${before} → ${await takesIn("dontgetnervous-demo")}`);
ok("and never in the real library", (await takesIn("dontgetnervous")) === 0);
await page.keyboard.press("Escape");
await page.waitForTimeout(600);
await page.reload(); await ready();
ok("once kept, it isn't offered again", (await notice()) === null, String(await notice()));
ok("no page errors", errors.length === 0, JSON.stringify(errors));
await browser.close();
