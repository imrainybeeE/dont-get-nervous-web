// A take on a 3,000-word tab should run about as smoothly as one on the 99-word sample: frames during the first 6 s of
// a demo take, and the time from Stop to the report. PROFILE=take or PROFILE=stop (Chromium) prints where that stretch
// spent its time.
// Usage: node app/scripts/wire/long-take.mjs [chromium|webkit]   (starts its own dev server; WORDS=90 is the control)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const { chromium, webkit } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
const words = Number(process.env.WORDS ?? 3000);
let failed = 0;
const ok = (name, pass, detail = "") => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${name}${detail === "" ? "" : "  " + JSON.stringify(detail)}`); };

await withApp(async base => {
  const browser = await engine.launch(launchOptions(engine));
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(base + "?demo");
  await page.waitForSelector("#rehearse", { timeout: 20000 }); await page.waitForTimeout(1200);
  const hash = await page.evaluate(async words => {
    const { sampleScripts } = await import("/src/backend/sampleScripts.ts");
    const { Backend } = await import("/src/backend/Backend.ts");
    const english = sampleScripts.find(s => s.language === "en").body;
    let body = "", count = 0, part = 1;
    while (count < words) { body += `# Part ${part++}\n\n${english}\n\n`; count += english.split(/\s+/).length; }
    const backend = await Backend.open();
    try {
      const doc = await backend.documents.create({ title: "Long speech", body: body.trim(), language: "en" });
      return `?demo#/doc/${doc.id}/${doc.tabs[0].script.id}`;
    } finally { backend.close(); }
  }, words);
  await page.goto(base + hash); await page.reload();
  await page.waitForSelector("#script p", { timeout: 20000 }); await page.waitForTimeout(2000);
  const shown = await page.evaluate(() => document.querySelector("#script")?.innerText.split(/\s+/).length ?? 0);
  ok(`the long tab is open (${shown} words)`, shown >= words * 0.9, shown);

  const cdp = engine === chromium && process.env.PROFILE ? await page.context().newCDPSession(page) : undefined;
  if (cdp) { await cdp.send("Profiler.enable"); await cdp.send("Profiler.setSamplingInterval", { interval: 200 }); }
  const measured = async (name, run) => {
    const profiling = cdp && process.env.PROFILE === name;
    if (profiling) await cdp.send("Profiler.start");
    const result = await run();
    if (profiling) printProfile((await cdp.send("Profiler.stop")).profile);
    return result;
  };

  // Frames from the press of Rehearse, so the panels' slide and the words' arrival are always included. The pointer stays
  // where Rehearse was clicked, over the script once the panels slide away, as a mouse user's does.
  await page.evaluate(() => {
    window.takeFrames = new Promise(done => {
      const gaps = []; let last = performance.now(); const start = last;
      const tick = now => { gaps.push(now - last); last = now; if (now - start < 6000) requestAnimationFrame(tick); else done(gaps); };
      requestAnimationFrame(tick);
    });
  });
  const frames = await measured("take", async () => {
    await page.click("#rehearse");
    return page.evaluate(() => window.takeFrames);
  });
  const said = await page.evaluate(() => document.querySelectorAll("#script .w.said").length);
  const sorted = [...frames].sort((a, b) => a - b);
  // Putting the take's words on the page is one hitch (about 0.2 s for 3,000 words in WebKit); the rest should be smooth.
  const mount = Math.round(sorted.at(-1)), worst = Math.round(sorted.at(-2)), slow = frames.filter(gap => gap > 50).length - 1;
  console.log(`frames ${frames.length}, p50 ${sorted[frames.length >> 1].toFixed(1)} ms, p95 ${sorted[Math.floor(frames.length * 0.95)].toFixed(1)} ms, words arrive ${mount} ms, then worst ${worst} ms, ${slow} over 50 ms, words said ${said}`);
  // The stuttering take dropped about 20 frames of 45-60 ms while the panels slid away.
  ok("the take runs smoothly once its words are on the page", slow <= 5 && worst < 150, { slow, worst });

  const toReport = await measured("stop", async () => {
    const stopped = Date.now();
    await page.keyboard.press("Escape");
    await page.waitForSelector(".report-sheet:not([inert]) h1", { timeout: 15000 }).catch(() => {});
    return Date.now() - stopped;
  });
  console.log(`Stop to report ${toReport} ms`);
  ok("no page errors", errors.length === 0, errors);
  await browser.close();
});
console.log(failed ? `${failed} failed` : "all passed");
process.exitCode = failed ? 1 : 0;

/** The app's heaviest functions in a CPU profile: time in the function itself, and including what it called. */
function printProfile(profile) {
  const byId = new Map(profile.nodes.map(node => [node.id, node])), parent = new Map();
  for (const node of profile.nodes) for (const child of node.children ?? []) parent.set(child, node.id);
  const name = frame => `${frame.functionName || "(anonymous)"} ${frame.url.replace(/^.*\/src\//, "src/").replace(/\?.*$/, "")}:${frame.lineNumber + 1}`;
  const self = new Map(), total = new Map();
  profile.samples.forEach((id, i) => {
    const ms = (profile.timeDeltas[i + 1] ?? 0) / 1000;
    const key = name(byId.get(id).callFrame);
    self.set(key, (self.get(key) ?? 0) + ms);
    const seen = new Set();
    for (let at = id; at !== undefined; at = parent.get(at)) {
      const frame = byId.get(at).callFrame;
      if (!/\/src\//.test(frame.url)) continue;
      const caller = name(frame);
      if (!seen.has(caller)) { seen.add(caller); total.set(caller, (total.get(caller) ?? 0) + ms); }
    }
  });
  const top = (map, n) => [...map].sort((a, b) => b[1] - a[1]).slice(0, n).map(([key, ms]) => `  ${ms.toFixed(0).padStart(6)}  ${key}`).join("\n");
  console.log("self time (ms):\n" + top(self, 14) + "\nincluding calls, app code (ms):\n" + top(total, 22));
}
