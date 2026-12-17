# don't get nervous!

A rehearsal coach that helps students learn a speech by heart, in English, Malay and Mandarin.

Try it at https://dont-get-nervous.pages.dev in Chrome, Edge or Safari, on a laptop, an iPad or a phone. No microphone to hand? https://dont-get-nervous.pages.dev/?demo opens a sample speech and replays a recorded take when you press Rehearse, so you can watch the tracking, Blackout and the report without speaking.

![A take in progress: each word lights up as it is said, and a misheard word shows what the app heard instead.](web/app/public/og.png)

Reading a script over and over doesn't tell you which words you actually know. This app listens while you rehearse, follows you word by word, and fades out the words you've learned until you speak the whole speech from memory.

## What it does

- **Follows your voice.** The script highlights each word as you say it. In word-for-word mode every word counts, and in meaning mode a paraphrase passes.
- **Fades what you know.** Each line you say cleanly fades a little more on the next take.
- **Blackout.** The screen goes dark and shows the speech one word at a time, only after you say each word.
- **Reports.** After each take you see the words you said from memory, the sentences that keep going wrong, long pauses, fillers and pace. Tap a word to hear yourself say it.
- **Drills.** Repeat one trouble spot until you say it cleanly several times in a row.
- **AI coach.** Ask about a line that won't stick, how to open, or what judges might ask. The coach never edits your speech. It sends changes as proposals that you accept or reject.
- **Judge round.** The AI asks a question a judge might ask and listens to your spoken answer. Its feedback names the sentences in your own script that hold a better answer, and it never writes an answer for you.
- **Any script.** Type it, dictate it, or import a Word file, a PDF, a web page or a photo of printed pages. The app reads photos with OCR inside the browser.

## Privacy

The app has no accounts, analytics or tracking. Scripts, recordings and rehearsal results stay in your browser's storage. Text leaves the device only when you use the AI coach or the judge, and it goes to Anthropic (Claude) unless you add a Gemini key of your own. Safari can only recognise speech online, so on Safari the app asks once before it uses the browser's online speech service.

## How it's built

- The app is TypeScript and Preact, built with Vite. It is a static site, plus one small Cloudflare Pages Function, and you can install it as a PWA.
- Speech recognition uses the browser's Web Speech API, on the device where the browser supports it. A custom tracker matches what you said against the script. It handles skipped words, restarts, either/or words such as "morning/afternoon", and word splitting in Malay and Chinese.
- The AI coach and judge use Claude Haiku 5.5 at low effort. The live site's free AI goes through a Cloudflare Pages Function ([`web/functions/api/claude.ts`](web/functions/api/claude.ts)) that holds the owner's Anthropic key on the server, so nobody needs a key and the key never reaches the browser. It allows only that model, caps answer length, and limits requests per visitor and per day. Settings also takes a Claude or Gemini key of your own, which stays on the device.
- Tesseract.js reads photos in English, Malay and Simplified Chinese, and pdf.js reads PDFs.
- `web/src/` is the engine, and `web/app/` is the interface. [`web/README.md`](web/README.md) maps the modules and follows one take through them.
- More than 1,600 tests run in Vitest, in Node and in real Chromium and WebKit browsers.

## Run it locally

```sh
cd web
npm install
npm run app          # dev server
npm run check        # typecheck, module graph, tests in Node, Chromium and WebKit
```

The free AI is Claude, through a small server function (`web/functions/api/claude.ts`) that holds the key, so no key ever reaches the browser. The dev server doesn't run it, so locally add your own key in Settings → AI.

## How it was made

One student built it, with AI coding agents (Claude and Codex) writing some of the code. I decided what to build, designed the screens and interactions, tested it on my own devices and with friends and family, and reviewed and directed every change. [`AGENTS.md`](AGENTS.md) is the brief those agents work from.
