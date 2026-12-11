// The screens off the workspace, as a student meets them: New speech's way to Settings closes the sheet first; every
// setting link lands on its setting with a visible focus ring on the chosen option; scroll areas fade under their bars;
// card names, copies and the duplicate notice; the Home buddy says it can be tapped, sits level with the cards and fits
// a 320 px phone; the link screens put the logo where Home does; renaming keeps the card's text; the themes grid; the
// restore message for a file that isn't a backup; New speech's titles and samples; the model choice; the account
// circle's hit area.
// Usage: node app/scripts/wire/screens-cards.mjs [chromium|webkit]   (starts its own dev server)
import { createRequire } from "node:module";
import { withApp } from "../review.mjs";
import { launchOptions } from "../browsers.mjs";
const { chromium, webkit } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
const engine = process.argv[2] === "webkit" ? webkit : chromium;
let failed = 0;
const ok = (name, pass, detail = "") => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"} ${name}${detail === "" ? "" : "  " + JSON.stringify(detail)}`); };
const laptop = { width: 1440, height: 900 }, ipad = { width: 1024, height: 1366 }, phone = { width: 390, height: 844 }, small = { width: 320, height: 568 };
const missing = "#/doc/AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA/AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAB";

await withApp(async base => {
  const browser = await engine.launch(launchOptions(engine));
  const errors = [];
  const fresh = async (viewport, touch = false) => {
    const context = await browser.newContext({ viewport, hasTouch: touch });
    // Headless browsers can't recognise speech on the device; say so plainly instead of reaching for a recogniser.
    await context.addInitScript(() => {
      for (const name of ["SpeechRecognition", "webkitSpeechRecognition"]) if (window[name]) window[name].available = async () => "unavailable";
    });
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.message));
    return { context, page };
  };
  const go = async (page, hash) => { await page.evaluate(to => { location.hash = to; }, hash); await page.waitForTimeout(1200); };
  const home = async page => {
    await page.goto(base + "#/home");
    await page.waitForSelector("#account", { timeout: 20000 });
    await page.waitForTimeout(900);
  };
  const addSample = async (page, language = "English") => {
    await home(page);
    await page.getByRole("button", { name: `${language} sample` }).click();
    await page.waitForFunction(() => /^#\/doc\//.test(location.hash), null, { timeout: 20000 });
    await page.waitForTimeout(800);
    const hash = await page.evaluate(() => location.hash);
    await home(page);
    await page.waitForSelector(".home-document", { timeout: 10000 });
    await page.waitForTimeout(600);
    return hash;
  };
  const openNewSpeech = async page => { await page.locator(".home-new").first().click(); await page.waitForTimeout(800); };
  const rect = (page, selector) => page.evaluate(s => {
    const r = document.querySelector(s)?.getBoundingClientRect();
    return r && { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) };
  }, selector);

  // 1. "Speech settings" from New speech's dictate route.
  {
    const { context, page } = await fresh(laptop);
    await page.goto(base + "#/settings/rehearsal");
    await page.waitForSelector(".settings-desk", { timeout: 20000 });
    await page.locator("label", { hasText: "This device only" }).click(); await page.waitForTimeout(400);
    await home(page);
    await openNewSpeech(page);
    await page.getByRole("button", { name: "Dictate" }).click();
    await page.getByRole("button", { name: "Start dictating" }).click();
    await page.getByRole("button", { name: "Speech settings" }).click({ timeout: 10000 });
    await page.waitForTimeout(1500);
    const state = await page.evaluate(() => ({ hash: location.hash, sheets: document.querySelectorAll("dialog[open]").length }));
    ok("1 Speech settings closes the New speech sheet and opens the speech setting", state.sheets === 0 && state.hash === "#/settings/rehearsal/speech", state);
    const closed = await page.getByRole("button", { name: "Close settings" }).click({ timeout: 3000 }).then(() => true, () => false);
    await page.waitForTimeout(1200);
    const after = await page.evaluate(() => location.hash);
    ok("1 Settings' Close then works", closed && !after.startsWith("#/settings"), { closed, after });
    await context.close();
  }

  // 2. Setting links, and 11 the sliders.
  {
    const { context, page } = await fresh(laptop);
    await home(page);
    await go(page, "#/settings/new-scripts");
    await page.locator(".settings-content label", { hasText: "Malay" }).first().click(); await page.waitForTimeout(300);
    const sections = ["appearance", "rehearsal", "ai", "new-scripts", "recordings", "account"];
    for (const section of sections) {
      await page.evaluate(id => { history.replaceState(history.state, "", "#/settings/" + id); window.dispatchEvent(new Event("dgn:settings-section")); }, section);
      await page.waitForTimeout(500);
      const rows = await page.evaluate(() => {
        const content = document.querySelector(".settings-content");
        const controls = [...content.querySelectorAll("input:not([type=file]), button, select, textarea, fieldset")];
        const names = [...content.querySelectorAll("[data-setting]")].map(element => element.dataset.setting);
        return { loose: controls.filter(control => !control.closest("[data-setting]")).map(control => control.getAttribute("aria-label") || control.textContent.trim().slice(0, 30) || control.outerHTML.slice(0, 60)),
          names, duplicates: names.filter((name, index) => names.indexOf(name) !== index), kebab: names.every(name => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) };
      });
      ok(`2 every setting in ${section} is a link target with its own name`, rows.names.length > 0 && rows.loose.length === 0 && rows.duplicates.length === 0 && rows.kebab, rows);
    }
    const links = [
      ["appearance/sounds"], ["appearance/text-size"], ["appearance/motion", true], ["appearance/colour-scheme", true],
      ["rehearsal/speech"], ["ai/toughness", true], ["ai/model", true], ["new-scripts/language", true], ["recordings/keep-recordings"], ["account/backup"],
    ];
    for (const [link, chosen] of links) {
      await home(page);
      await go(page, "#/settings/" + link);
      const landed = await page.evaluate(name => {
        const target = document.querySelector(`[data-setting="${name}"]`), active = document.activeElement, scroll = document.querySelector(".settings-scroll");
        const ring = element => { if (!element) return false; const style = getComputedStyle(element); return style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0; };
        const options = target ? [...target.querySelectorAll("input[type=radio], [role=radio]")] : [];
        return { found: !!target, inside: !!target && target.contains(active), active: active?.outerHTML.slice(0, 70),
          chosen: !!active?.matches("input:checked, [aria-checked=true]"), first: options[0] === active && options.length > 1,
          ring: ring(active) || (!!active?.matches(".dgn-segment input") && ring(active.nextElementSibling)) || ring(active?.closest(".settings-theme-select")),
          top: target && scroll ? Math.round(target.getBoundingClientRect().top - scroll.getBoundingClientRect().top) : undefined,
          bottom: target && scroll ? Math.round(target.getBoundingClientRect().bottom - scroll.getBoundingClientRect().top) : undefined,
          room: scroll?.clientHeight, end: scroll ? Math.ceil(scroll.scrollTop + scroll.clientHeight) >= scroll.scrollHeight : undefined };
      }, link.split("/")[1]);
      // In view, under its section's heading when it is near the top of its section.
      ok(`2 #/settings/${link} scrolls to its setting and focuses it with a visible ring`, landed.found && landed.inside && landed.ring && landed.top >= 0 && landed.bottom <= landed.room, landed);
      if (chosen) ok(`2 #/settings/${link} focuses the chosen option`, landed.chosen, landed);
    }
    await go(page, "#/settings/new-scripts/language");
    ok("2 in a choice the chosen option gets focus, not the first", await page.evaluate(() => document.activeElement?.closest("label")?.textContent) === "Malay");
    await go(page, "#/settings/rehearsal");
    const sliders = await page.evaluate(() => [...document.querySelectorAll(".settings-content .dgn-slider")].map(slider => {
      const input = slider.querySelector("input"), range = slider.nextElementSibling?.matches(".settings-slider-range") ? slider.nextElementSibling : slider.querySelector(".settings-slider-range");
      const ends = range ? [...range.children].map(end => ({ text: end.textContent, box: end.getBoundingClientRect() })) : [];
      const track = input.getBoundingClientRect();
      return { label: slider.querySelector("label").textContent, numerals: getComputedStyle(slider.querySelector("output")).fontVariantNumeric,
        ends: ends.map(end => end.text), underEnds: ends.length === 2 && Math.abs(ends[0].box.left - track.left) < 4 && Math.abs(ends[1].box.right - track.right) < 4 && ends[0].box.top >= track.bottom,
        quiet: ends.length === 2 && getComputedStyle(range.children[0]).fontSize };
    }));
    ok("11 slider values use tabular numerals", sliders.length > 0 && sliders.every(slider => /tabular-nums/.test(slider.numerals)), sliders);
    ok("11 each slider shows its minimum and maximum under its ends", sliders.every(slider => slider.underEnds), sliders);
    // One scale for both, so the same number of runs sits at the same place on each.
    // "Disappears" can't be 0, so it runs 1 to 6, drawn from where 1 is on "shrinks" (0 to 6).
    ok("11 the two clean-run sliders share one scale", JSON.stringify(sliders.slice(0, 2).map(slider => slider.ends)) === JSON.stringify([["0 runs", "6 runs"], ["1 run", "6 runs"]]), sliders);
    await context.close();
  }

  // 3. Fades under the bars; 10 the Write step's title; 13 samples in New speech.
  {
    const { context, page } = await fresh(laptop);
    await addSample(page);
    await go(page, "#/settings/appearance");
    const mask = selector => page.evaluate(s => { const style = getComputedStyle(document.querySelector(s)); return style.maskImage || style.webkitMaskImage; }, selector);
    ok("3 Settings fades its content out under the breadcrumb", /gradient/.test(await mask(".settings-scroll")), await mask(".settings-scroll"));
    await home(page);
    await openNewSpeech(page);
    await page.getByRole("button", { name: "Write or paste" }).click(); await page.waitForTimeout(500);
    const heading = await page.evaluate(() => { const h = document.querySelector("#newdoc-heading"); const box = h.getBoundingClientRect(); return { text: h.textContent, w: box.width, h: box.height }; });
    ok("10 the Write step shows the sheet's title, New speech", heading.text === "New speech" && heading.w > 40 && heading.h > 10, heading);
    await page.getByLabel("Your script").fill("Good morning Pn. Aminah, En. Rahman and Dr. Tan. Today I will talk about sleep, and why students need more of it.\n\n" + "Sleep matters. ".repeat(120));
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForSelector(".newdoc-review", { timeout: 10000 }); await page.waitForTimeout(500);
    const title = await page.getByLabel("Title").inputValue();
    ok("4 a title skips a greeting full of honorifics and names the topic, with no ellipsis", title === "Sleep, and why students need more of it", title);
    ok("3 the check step fades its content under the back and close row", /gradient/.test(await mask(".newdoc-sheet .modal-sheet-scroll")), await mask(".newdoc-sheet .modal-sheet-scroll"));
    const rest = await page.evaluate(() => { const scroll = document.querySelector(".newdoc-sheet .modal-sheet-scroll"); scroll.scrollTop = 0; return Math.round(document.querySelector("#newdoc-heading").getBoundingClientRect().top - scroll.getBoundingClientRect().top); });
    ok("3 at rest the fade covers only the padding above the heading", rest >= 12, rest);
    await page.getByRole("button", { name: "Close" }).click(); await page.waitForTimeout(400);
    const discard = page.getByRole("button", { name: "Discard" });
    if (await discard.count()) { await discard.click(); }
    await page.waitForTimeout(900);
    await openNewSpeech(page);
    const samples = await page.evaluate(() => [...document.querySelectorAll("dialog[open] button")].map(button => button.getAttribute("aria-label") || button.textContent.trim()));
    ok("13 New speech offers the three samples", ["English sample", "Malay sample", "Mandarin sample"].every(name => samples.includes(name)) && /Try a sample/.test(await page.locator("dialog[open]").innerText()), samples);
    if (samples.includes("Malay sample")) {
      await page.locator("dialog[open]").getByRole("button", { name: "Malay sample" }).click();
      const opened = await page.waitForFunction(() => /^#\/doc\//.test(location.hash), null, { timeout: 15000 }).then(() => true, () => false);
      await page.waitForTimeout(800);
      const lang = await page.locator("#col").getAttribute("lang").catch(() => null);
      ok("13 choosing one makes and opens that sample", opened && lang === "ms", { opened, lang });
    }
    await context.close();
  }

  // 4d/e names and copies; 5 the buddy; 7 rename; 15 the account circle; 12 a 320 px phone; 6 the logo.
  {
    const { context, page } = await fresh(laptop);
    const live = await addSample(page);
    const more = await page.locator(".home-more").first().getAttribute("aria-label");
    ok("4 a card's menu button is named for its speech", more === "More for Sample pitch (English)", more);
    await page.locator(".home-card-slot").first().hover();
    await page.locator(".home-more").first().click(); await page.waitForTimeout(300);
    await page.getByRole("menuitem", { name: "Duplicate" }).click(); await page.waitForTimeout(900);
    const notice = await page.evaluate(() => [...document.querySelectorAll(".dgn-toast, [role=status]")].map(element => element.textContent).join(" | "));
    ok("4 Duplicate names the copy it made", /Made “Sample pitch \(English\) \(copy\)”/.test(notice), notice);

    const buddy = await page.evaluate(() => {
      const element = document.querySelector(".home-companion .home-buddy"), caption = [...document.querySelectorAll(".home-companion *")].find(node => node.children.length === 0 && node.textContent === "Ask your coach");
      const cards = document.querySelector(".home-documents").getBoundingClientRect(), box = element.getBoundingClientRect();
      const visible = caption && caption.getBoundingClientRect().height > 0 && getComputedStyle(caption).visibility === "visible";
      return { caption: !!visible, cursor: getComputedStyle(element).cursor, captionCursor: caption && getComputedStyle(caption).cursor, offset: Math.round(box.top - cards.top) };
    });
    ok("5 the buddy has a visible caption, Ask your coach, in the column", buddy.caption, buddy);
    ok("5 the buddy and its caption show a pointer", buddy.cursor === "pointer" && buddy.captionCursor === "pointer", buddy);
    ok("5 in the column the buddy is level with the top of the cards", Math.abs(buddy.offset) <= 2, buddy);
    if (buddy.caption) {
      await page.locator(".home-companion").getByText("Ask your coach", { exact: true }).click(); await page.waitForTimeout(800);
      ok("5 tapping the caption opens the coach, as the buddy does", await page.locator(".home-coach-column").count() === 1);
      await page.getByRole("button", { name: "Close the coach" }).click(); await page.waitForTimeout(500);
    }

    await page.locator(".home-card-slot").first().hover();
    await page.locator(".home-more").first().click(); await page.waitForTimeout(300);
    await page.getByRole("menuitem", { name: "Rename" }).click(); await page.waitForTimeout(400);
    const renaming = await page.evaluate(() => {
      const slot = document.querySelector(".home-card-slot[data-editing]"), shown = s => { const element = slot?.querySelector(s); return !!element && getComputedStyle(element).visibility === "visible" && element.getBoundingClientRect().height > 0; };
      const field = slot?.querySelector(".home-rename")?.getBoundingClientRect(), preview = slot?.querySelector(".home-document-preview")?.getBoundingClientRect();
      return { preview: shown(".home-document-preview"), evidence: shown(".home-document-evidence"), title: shown(".home-document-title"), clear: !!field && !!preview && field.bottom <= preview.top + 1 };
    });
    ok("7 renaming keeps the preview and evidence line, and only the title becomes the field", renaming.preview && renaming.evidence && !renaming.title && renaming.clear, renaming);
    await page.keyboard.press("Escape");

    const logos = {};
    for (const [name, viewport] of Object.entries({ laptop, ipad, phone, small })) {
      await page.setViewportSize(viewport);
      await home(page);
      const onHome = await rect(page, "#logo");
      await go(page, missing);
      const unknown = await rect(page, "#logo");
      logos[name] = { onHome, unknown };
      ok(`6 the unknown-link screen puts the logo where Home does (${name})`, !!unknown && unknown.x === onHome.x && unknown.y === onHome.y, logos[name]);
    }
    await page.setViewportSize(laptop);
    await home(page);
    const homeLogo = await rect(page, "#logo");
    const original = page.locator('.home-card-slot:has(.home-document[aria-label="Sample pitch (English)"])');
    await original.hover();
    await original.locator(".home-more").click(); await page.waitForTimeout(300);
    await page.getByRole("menuitem", { name: "Delete" }).click(); await page.waitForTimeout(600);
    await go(page, live);
    const deletedScreen = await page.evaluate(() => document.querySelector(".boot-title")?.textContent);
    const deletedLogo = await rect(page, "#logo");
    ok("6 the deleted-speech screen puts the logo where Home does", deletedScreen === "This speech was deleted" && deletedLogo?.x === homeLogo.x && deletedLogo?.y === homeLogo.y, { deletedScreen, deletedLogo, homeLogo });

    await page.getByRole("button", { name: "Restore" }).click(); await page.waitForTimeout(1200);
    await page.setViewportSize(phone);
    await home(page);
    const band = await page.evaluate(() => {
      const caption = [...document.querySelectorAll(".home-companion *")].find(node => node.children.length === 0 && node.textContent === "Ask your coach");
      return !!caption && caption.getBoundingClientRect().height > 0;
    });
    ok("5 the band shows the caption too", band);
    const account = await page.evaluate(() => {
      const button = document.querySelector("#account"), box = button.getBoundingClientRect(), x = box.left + box.width / 2, y = box.top + box.height / 2;
      const hits = [[-21.5, -21.5], [21.5, -21.5], [-21.5, 21.5], [21.5, 21.5], [-21.5, 0], [21.5, 0], [0, -21.5], [0, 21.5]]
        .map(([dx, dy]) => document.elementFromPoint(x + dx, y + dy)?.closest("#account") === button);
      return { size: [Math.round(box.width), Math.round(box.height)], hits };
    });
    ok("15 the account circle answers taps across 44 × 44 on a phone", account.hits.every(Boolean), account);
    await page.setViewportSize(small);
    await home(page);
    const fit = await page.evaluate(() => {
      const column = document.querySelector(".home-column").getBoundingClientRect();
      const parts = [...document.querySelectorAll(".home-companion .home-buddy, .home-companion .home-buddy *")].map(element => element.getBoundingClientRect()).filter(box => box.width > 0);
      return { column: [Math.round(column.left), Math.round(column.right)], left: Math.round(Math.min(...parts.map(box => box.left))), right: Math.round(Math.max(...parts.map(box => box.right))) };
    });
    ok("12 on a 320 px phone the buddy stays inside the column", fit.left >= fit.column[0] - 0.5 && fit.right <= fit.column[1] + 0.5, fit);
    await context.close();
  }

  // 8 themes grid; 9 restore; 14 model.
  for (const [name, viewport, columns] of [["laptop", laptop, 3], ["ipad", ipad, 3], ["phone", phone, 2]]) {
    const { context, page } = await fresh(viewport, name !== "laptop");
    await home(page);
    await go(page, "#/settings/appearance");
    const grid = await page.evaluate(() => {
      const element = document.querySelector(".settings-theme-grid");
      const cards = [...element.children].map(card => ({ custom: card.dataset.custom === "true", w: Math.round(card.getBoundingClientRect().width), name: card.querySelector(".settings-theme-name")?.textContent }));
      return { columns: getComputedStyle(element).gridTemplateColumns.split(" ").length, width: Math.round(element.getBoundingClientRect().width), cards };
    });
    const builtIn = grid.cards.find(card => !card.custom)?.w, custom = grid.cards.filter(card => card.custom);
    ok(`8 the themes grid has ${columns} columns (${name})`, grid.columns === columns, grid);
    // A custom card is a card like the others: its name has a line of its own, with its actions under it.
    ok(`8 a custom theme card is one column wide (${name})`, custom.length > 0 && custom.every(card => Math.abs(card.w - builtIn) <= 1), grid);
    if (name === "laptop") {
      const actions = await page.evaluate(() => [...document.querySelector('.settings-theme-card[data-custom="true"]').querySelectorAll(".settings-theme-actions button")].map(button => button.getAttribute("aria-label")));
      ok("8 a custom theme card carries all four actions, as in T3 Code", JSON.stringify(actions) === JSON.stringify(["Duplicate Sage", "Edit Sage", "Export Sage", "Delete Sage"]), actions);
      await page.getByRole("button", { name: "Edit Sage" }).click(); await page.waitForTimeout(700);
      const sheet = page.locator("dialog[open]");
      ok("8 its Edit sheet offers Export and Delete", await sheet.getByRole("button", { name: "Export" }).count() === 1 && await sheet.getByRole("button", { name: "Delete" }).count() === 1);
      await sheet.getByRole("button", { name: "Delete" }).click(); await page.waitForTimeout(1200);
      const gone = await page.evaluate(() => ({ cards: [...document.querySelectorAll(".settings-theme-name")].map(element => element.textContent), focus: document.activeElement?.getAttribute("aria-label"), sheets: document.querySelectorAll("dialog[open]").length }));
      ok("8 Delete closes the sheet, removes the theme and moves focus to the theme in use", gone.sheets === 0 && !gone.cards.includes("Sage") && /^Use /.test(gone.focus ?? ""), gone);
      await page.getByRole("button", { name: "Undo" }).click(); await page.waitForTimeout(500);
      ok("8 Undo puts it back", await page.locator(".settings-theme-name", { hasText: "Sage" }).count() === 1);
    }
    await context.close();
  }
  {
    const { context, page } = await fresh(laptop);
    await home(page);
    await go(page, "#/settings/account");
    const input = page.locator(".settings-content input[type=file]");
    await input.setInputFiles({ name: "page.html", mimeType: "text/html", buffer: Buffer.from("<!doctype html><html><body>Hello</body></html>") });
    await page.waitForTimeout(800);
    const note = () => page.evaluate(() => [...document.querySelectorAll(".settings-content [role=alert]")].map(element => element.textContent).join(" | "));
    ok("9 restoring a file that isn't a backup says so", /^This isn't a don't get nervous! backup file\./.test(await note()), await note());
    await input.setInputFiles({ name: "dgn-backup.json", mimeType: "application/json", buffer: Buffer.from('{"format":"dontgetnervous-backup","version":1,"records":[{"id"') });
    await page.waitForTimeout(800);
    ok("9 a damaged backup keeps the damaged-data message", /invalid or damaged/.test(await note()), await note());

    await go(page, "#/settings/ai");
    // The model sits in OpenRouter's details.
    const details = async () => { if (!await page.locator('[data-setting="openrouter"] details[open]').count()) await page.locator('[data-setting="openrouter"] summary').click(); await page.waitForTimeout(200); };
    await details();
    const model = await page.evaluate(() => {
      const row = document.querySelector('[data-setting="model"]');
      return { options: row ? [...row.querySelectorAll("label")].map(label => label.textContent.trim()) : [], chosen: row?.querySelector("input:checked")?.closest("label")?.textContent,
        field: !!row?.querySelector("input[type=text], input:not([type])"), raw: /nvidia\//.test(row?.textContent ?? "") };
    });
    ok("14 the model is a choice of free models by name, plus Other", JSON.stringify(model.options) === JSON.stringify(["Nemotron 3.5 Super", "Nemotron 3 Ultra", "Any free model", "Other"]) && model.chosen === "Nemotron 3.5 Super" && !model.field && !model.raw, model);
    if (model.options.length === 4) {
      await page.locator('[data-setting="model"] label', { hasText: "Nemotron 3 Ultra" }).click(); await page.waitForTimeout(500);
      await page.reload(); await page.waitForSelector(".settings-desk", { timeout: 20000 }); await page.waitForTimeout(800);
      ok("14 a chosen model is kept", await page.evaluate(() => document.querySelector('[data-setting="model"] input:checked')?.closest("label")?.textContent) === "Nemotron 3 Ultra");
      await details();
      await page.locator('[data-setting="model"] label', { hasText: "Other" }).click(); await page.waitForTimeout(300);
      const field = page.locator('[data-setting="model"]').getByLabel("Model ID");
      ok("14 Other reveals a field for the model's ID", await field.count() === 1);
      await field.fill("meta-llama/llama-4:free"); await field.press("Enter"); await page.waitForTimeout(500);
      await page.reload(); await page.waitForSelector(".settings-desk", { timeout: 20000 }); await page.waitForTimeout(800);
      const kept = await page.evaluate(() => ({ chosen: document.querySelector('[data-setting="model"] input:checked')?.closest("label")?.textContent, value: document.querySelector('[data-setting="model"] .dgn-field-input')?.value }));
      ok("14 a typed model ID is kept, under Other", kept.chosen === "Other" && kept.value === "meta-llama/llama-4:free", kept);
    }
    await context.close();
  }

  ok("no page errors", errors.length === 0, errors);
  await browser.close();
});
console.log(failed ? `${failed} failed` : "all passed");
process.exitCode = failed ? 1 : 0;
