// Editing in place behaves like a document: Enter makes lines, "# " makes a heading styled as one, paste and drop
// bring plain text only, no bold or italics, undo works, emptying shows the hint, and input methods (Chinese) commit
// cleanly. The field stays one plain line per element throughout. Run in Chromium and WebKit.
import { createRequire } from "node:module";
import { launchOptions } from "../browsers.mjs";
const require = createRequire(new URL("../../../package.json", import.meta.url));
const { chromium, webkit } = require("playwright");
const name = process.argv[2] === "webkit" ? "webkit" : "chromium";
const engine = name === "webkit" ? webkit : chromium;
const mod = process.platform === "darwin" ? "Meta" : "Control";
const ok = (label, pass, detail = "") => console.log(`${pass ? "ok  " : "FAIL"} ${label}${detail ? "  " + detail : ""}`);
const browser = await engine.launch(launchOptions(engine));
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", e => errors.push(e.message));
const text = () => page.evaluate(() => [...document.querySelectorAll(".script-editor-field > div")].map(d => d.textContent).join("\n"));
const plain = () => page.evaluate(() => [...document.querySelector(".script-editor-field").childNodes].every(line => line instanceof HTMLDivElement
  && [...line.childNodes].every((n, i, all) => n instanceof Text || (n instanceof HTMLBRElement && i === all.length - 1))));
const kinds = () => page.evaluate(() => [...document.querySelectorAll(".script-editor-field > div")].map(d => d.className.replace("ed-line ed-", "")));
await page.goto(`http://127.0.0.1:${process.env.PORT ?? 5420}/?demo`);
await page.waitForSelector("#script p", { timeout: 15000 });
await page.waitForTimeout(800);
await page.click("#tabs .tab >> nth=2");
await page.waitForTimeout(700);
await page.click("#script .script-read p");
await page.waitForSelector(".script-editor-field");
const original = await text();

// Enter, and a heading
await page.keyboard.press(`${mod}+ArrowDown`);
await page.keyboard.press("Enter"); await page.keyboard.press("Enter");
await page.keyboard.type("# A new part");
await page.keyboard.press("Enter");
await page.keyboard.type("Its first line.");
await page.waitForTimeout(200);
let k = await kinds();
ok("a line starting with # after a blank line is a heading", k.at(-2) === "heading" && k.at(-3) === "blank" && k.at(-1) === "text", JSON.stringify(k.slice(-4)));
ok("the field stays one plain line per element", await plain());
const headingSize = await page.evaluate(() => getComputedStyle(document.querySelectorAll(".script-editor-field .ed-heading")[0] ?? document.body).fontSize);
ok("headings use heading type", headingSize === "14px", headingSize);

// Shift+Enter is a new line too
await page.keyboard.press("Shift+Enter");
await page.keyboard.type("Second line.");
ok("Shift+Enter makes a new line, not a break inside one", await plain() && (await text()).endsWith("Its first line.\nSecond line."), JSON.stringify((await text()).slice(-40)));

// Bold does nothing
await page.keyboard.press(`${mod}+a`);
await page.keyboard.press(`${mod}+b`);
await page.keyboard.press("ArrowRight");
ok("no bold or italics", await page.evaluate(() => !document.querySelector(".script-editor-field b, .script-editor-field strong, .script-editor-field i, .script-editor-field span")));

// Paste brings plain text only
await page.evaluate(() => {
  const data = new DataTransfer();
  data.setData("text/html", "<p><b>Bold</b> pasted</p><p>Next <i>para</i></p>");
  data.setData("text/plain", "Bold pasted\n\nNext para");
  document.querySelector(".script-editor-field").dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
});
await page.waitForTimeout(200);
ok("paste brings plain lines", (await text()).endsWith("Second line.Bold pasted\n\nNext para") && await plain(), JSON.stringify((await text()).slice(-45)));

// Chinese through an input method (Chromium can drive one)
if (name === "chromium") {
  const cdp = await page.context().newCDPSession(page);
  await page.keyboard.press("Enter");
  await cdp.send("Input.imeSetComposition", { text: "ni", selectionStart: 2, selectionEnd: 2 });
  await cdp.send("Input.imeSetComposition", { text: "nihao", selectionStart: 5, selectionEnd: 5 });
  await cdp.send("Input.insertText", { text: "你好" });
  await page.waitForTimeout(200);
  ok("an input method's text commits cleanly", (await text()).endsWith("\n你好") && await plain(), JSON.stringify((await text()).slice(-12)));
}

// Leaving saves, and the reading view shows the heading
await page.keyboard.press("Escape");
await page.waitForTimeout(1200);
const read = await page.evaluate(() => ({ editor: !!document.querySelector(".script-editor-field"), headings: [...document.querySelectorAll("#script h3")].map(h => h.textContent) }));
ok("Escape saves and the new part is a heading when reading", !read.editor && read.headings.includes("A new part"), JSON.stringify(read));

// Undo, in an editing session of its own (WebKit groups all typing since the editor opened into one undo step)
await page.click("#script .script-read p");
await page.waitForSelector(".script-editor-field");
const before = await text();
await page.keyboard.type(" Undo me");
await page.waitForTimeout(100);
await page.keyboard.press(`${mod}+z`);
await page.waitForTimeout(200);
ok("undo takes typing back", await text() === before, JSON.stringify((await text()).slice(0, 40)));
ok("the field is still plain after undo", await plain());
await page.keyboard.press("Escape");
await page.waitForTimeout(1000);

// Emptying shows the hint; typing again works
await page.click("#script .script-read p");
await page.waitForSelector(".script-editor-field");
await page.keyboard.press(`${mod}+a`);
await page.keyboard.press("Backspace");
await page.waitForTimeout(200);
const empty = await page.evaluate(() => { const f = document.querySelector(".script-editor-field"); return { cls: f.className, hint: getComputedStyle(f, "::before").content }; });
ok("an empty script shows the hint", /is-empty/.test(empty.cls) && /Type or paste/.test(empty.hint), JSON.stringify(empty));
await page.keyboard.type("Fresh start.");
ok("typing into an empty script works", (await text()) === "Fresh start." && await plain(), JSON.stringify(await text()));
// Put the tab back as it was
await page.keyboard.press(`${mod}+a`);
await page.evaluate(t => document.execCommand("insertText", false, t), original);
await page.keyboard.press("Escape");
await page.waitForTimeout(1200);
ok("no page errors", errors.length === 0, JSON.stringify(errors));
await browser.close();
