// Main buttons keep their colour under the pointer: a main button is tinted glass and keeps its tint.
// Usage: node app/scripts/wire/button-hover.mjs [chromium|webkit]   (starts its own dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const require = createRequire(new URL("../../../package.json", import.meta.url));
const { chromium, webkit } = require("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
let failed = 0;
const ok = (label, pass, detail = "") => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${label}${detail ? "  " + detail : ""}`); };
await withApp(async base => {
const browser = await engine.launch(launchOptions(engine));
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(base + "#/home");
await page.getByRole("button", { name: "New speech" }).first().click();
await page.getByRole("button", { name: "Write or paste" }).click();
await page.getByLabel("Your script", { exact: true }).fill("Good morning, judges.");
const primary = page.getByRole("button", { name: "Continue" });
const look = () => primary.evaluate(b => { const s = getComputedStyle(b); return { bg: s.backgroundColor, image: s.backgroundImage, ink: s.color }; });
const before = await look();
await primary.hover(); await page.waitForTimeout(300);
const hovered = await look();
// A main button is tinted glass: its tint is a background layer, so it shows as an image, not a colour.
const tinted = look => /gradient/.test(look.image) || (look.bg !== "rgba(0, 0, 0, 0)" && !/0\.0[0-9]\)$/.test(look.bg));
ok("a main button keeps its tint under the pointer", hovered.ink === before.ink && tinted(before) && tinted(hovered), JSON.stringify({ before, hovered }));
await browser.close();
});
console.log(failed ? `${failed} failed` : "all passed");
process.exitCode = failed ? 1 : 0;
