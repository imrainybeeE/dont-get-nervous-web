// Dictating shows the words it hears as they arrive, and unpunctuated Malay dictation (as browser recognisers return
// it) is titled by its topic without the closing thanks. The browser's recogniser is stood in for (Chromium only).
// Usage: node app/scripts/wire/dictate-heard.mjs chromium   (starts its own dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const { chromium } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
const out = process.env.SHOTS ?? "";
let failed = 0;
const ok = (name, pass, detail) => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${name}${pass || detail === undefined ? "" : "  " + JSON.stringify(detail)}`); };
const phrase = "selamat pagi para hakim hari ini saya ingin bercakap tentang sampah di sekolah terima kasih";

await withApp(async base => {
  const browser = await chromium.launch(launchOptions(chromium, { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] }));
  const context = await browser.newContext({ viewport: { width: Number(process.env.W ?? 1440), height: Number(process.env.H ?? 900) }, permissions: ["microphone"] });
  await context.addInitScript(words => {
    const say = words.split(" ");
    class StandIn {
      constructor() { this.lang = ""; this.continuous = true; this.interimResults = true; this.maxAlternatives = 1; this.processLocally = false; this.results = []; this.timers = []; }
      start() {
        this.timers.push(setTimeout(() => this.onstart?.(), 60));
        say.forEach((_, i) => i % 2 || this.timers.push(setTimeout(() => {
          this.results.push({ 0: { transcript: say.slice(i, i + 2).join(" ") + " ", confidence: 0.95 }, length: 1, isFinal: true });
          this.onresult?.({ resultIndex: this.results.length - 1, results: Object.assign([...this.results], { item: k => this.results[k] }) });
        }, 600 + i * 350)));
      }
      stop() { this.timers.forEach(clearTimeout); setTimeout(() => this.onend?.(), 30); }
      abort() { this.stop(); }
      static async available() { return "available"; }
      static async install() { return true; }
    }
    window.SpeechRecognition = window.webkitSpeechRecognition = StandIn;
  }, phrase);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(base + "#/home");
  await page.getByRole("button", { name: /New speech/ }).first().click();
  await page.getByRole("button", { name: "Dictate" }).click();
  await page.locator(".newdoc-sheet").getByRole("radio", { name: "Malay" }).first().check({ force: true });
  await page.getByRole("button", { name: "Start dictating" }).click();
  const heard = await page.waitForFunction(() => document.querySelector(".newdoc-heard")?.textContent, null, { timeout: 15000 })
    .then(handle => handle.jsonValue(), () => "");
  ok("while listening, the words heard so far show", /selamat pagi/.test(heard), heard);
  await page.waitForFunction(() => /terima kasih/.test(document.querySelector(".newdoc-heard")?.textContent ?? ""), null, { timeout: 15000 }).catch(() => {});
  ok("and keep up as more arrive", /terima kasih$/.test(await page.locator(".newdoc-heard").textContent()), await page.locator(".newdoc-heard").textContent());
  if (out) await page.screenshot({ path: `${out}/dictate-heard.png` });
  await page.getByRole("button", { name: "Finish" }).click();
  await page.waitForSelector(".newdoc-sheet input", { timeout: 15000 });
  const title = await page.locator(".newdoc-sheet input").first().inputValue();
  ok("the draft is titled by its topic, without the thanks", title === "Sampah di sekolah", title);
  ok("no page errors", errors.length === 0, errors);
  await browser.close();
});
console.log(failed ? `${failed} failed` : "all passed");
process.exitCode = failed ? 1 : 0;
