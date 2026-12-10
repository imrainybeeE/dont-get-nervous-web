// A scrolled report fades out under its bar with nothing left showing: the strip right under the bar is plain sheet
// even when the headline's commas sit just behind it.
// Usage: node app/scripts/wire/report-edge.mjs [chromium|webkit]   (starts its own dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const { chromium, webkit } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
let failed = 0;
const ok = (name, pass, detail = "") => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${name}${detail === "" ? "" : "  " + JSON.stringify(detail)}`); };

await withApp(async base => {
  const browser = await engine.launch(launchOptions(engine));
  const page = await browser.newPage({ viewport: { width: 1440, height: 700 } });
  await page.goto(base + "?demo"); await page.waitForSelector("#script p", { timeout: 20000 }); await page.waitForTimeout(1000);
  await page.click("#rehearse");
  await page.waitForFunction(() => /Listening/.test(document.querySelector("#listening")?.textContent ?? ""), null, { timeout: 15000 });
  await page.waitForTimeout(5000); await page.keyboard.press("Escape");
  await page.waitForFunction(() => { const s = document.querySelector(".report-sheet"); return s && !s.hidden && !s.inert; }, null, { timeout: 8000 });
  await page.waitForTimeout(1500);
  for (const under of [1, 2, 3]) {
    const clip = await page.evaluate(under => {
      const scroll = document.querySelector(".report-scroll"), h1 = scroll.querySelector("h1");
      scroll.scrollTop += h1.getBoundingClientRect().bottom - scroll.getBoundingClientRect().top - under;
      const r = scroll.getBoundingClientRect();
      return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: 4 };
    }, under);
    await page.waitForTimeout(150);
    const pixels = await page.screenshot({ clip, type: "png" });
    // Every pixel of the strip should match its first one (the sheet colour).
    const plain = await page.evaluate(async bytes => {
      const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: "image/png" }));
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height), context = canvas.getContext("2d");
      context.drawImage(bitmap, 0, 0);
      const data = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
      let worst = 0;
      for (let i = 0; i < data.length; i += 4) worst = Math.max(worst, Math.abs(data[i] - data[0]) + Math.abs(data[i + 1] - data[1]) + Math.abs(data[i + 2] - data[2]));
      return worst;
    }, [...pixels]);
    ok(`with the headline ${under} px behind the bar, nothing shows under it`, plain <= 6, plain);
  }
  await browser.close();
});
console.log(failed ? `${failed} failed` : "all passed");
process.exitCode = failed ? 1 : 0;
