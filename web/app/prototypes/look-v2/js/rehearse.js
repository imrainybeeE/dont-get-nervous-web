// Word motion port from web/app/prototypes/blackout-final/main.ts (112–162, 169–201,
// 292–419) and ScriptModel/WordTokenizer.ts. Only the source of word events changes.
const graphemeSegmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
const chineseWords = new Intl.Segmenter("zh-Hans", { granularity: "word" });
const graphemes = text => [...graphemeSegmenter.segment(text)].map(({ segment }) => segment);
const isHan = c => /^\p{Ideographic}/u.test(c);
const isLetter = c => /^\p{Alphabetic}/u.test(c);
const isNumber = c => /^\p{N}/u.test(c);
const isWordChar = c => !isHan(c) && (isLetter(c) || isNumber(c) || /^\p{Mn}+$/u.test(c));

// Port the reference's spoken ranges, including contractions, hyphens, alternatives,
// currency and decimal separators. The Han branch uses the same ICU word dictionary.
// Keep variation selectors inside their grapheme in this visual-only prototype.
function spokenRanges(text) {
  const chars = graphemes(text), offsets = [0], result = [];
  for (const c of chars) offsets.push(offsets.at(-1) + c.length);
  for (let i = 0; i < chars.length;) {
    const c = chars[i];
    let j = i + 1;
    if (isHan(c)) {
      while (j < chars.length && isHan(chars[j])) j++;
      for (const { segment, index } of chineseWords.segment(chars.slice(i, j).join(""))) {
        result.push({ start: offsets[i] + index, end: offsets[i] + index + segment.length });
      }
    } else if (isWordChar(c) || (/^[$£€]$/u.test(c) && j < chars.length && isNumber(chars[j]))) {
      while (j < chars.length) {
        const d = chars[j], prev = chars[j - 1], next = chars[j + 1];
        if (isWordChar(d)) { j++; continue; }
        if (next && ((/^['’ʼ‐‑-]$/u.test(d) && isWordChar(prev) && isWordChar(next))
          || (d === "/" && isLetter(prev) && isLetter(next))
          || (/^[,.]$/u.test(d) && isNumber(prev) && isNumber(next)))) { j += 2; continue; }
        if (/^[%°]$/u.test(d) && isNumber(prev)) j++;
        break;
      }
      result.push({ start: offsets[i], end: offsets[j] });
    }
    i = j;
  }
  return result;
}

// As in displayText(), attach opening quotes and trailing punctuation. Bound each
// expansion by neighbouring ranges so no character is duplicated on the paper.
function pieces(text) {
  // ScriptDocument.cueRanges: matching round/square brackets on one line
  // are stage directions, never spoken. Keep their exact text on the page.
  const cues = [];
  const brackets = new Map([["(", ")"], ["[", "]"], ["（", "）"], ["【", "】"], ["［", "］"]]);
  let open, offset = 0;
  for (const char of graphemes(text)) {
    if (/^[\r\n\u000b\f\u0085\u2028\u2029]/u.test(char)) open = undefined;
    else if (open) {
      if (char === open.closer) { cues.push({ start: open.start, end: offset + char.length }); open = undefined; }
    } else if (brackets.has(char)) open = { start: offset, closer: brackets.get(char) };
    offset += char.length;
  }
  if (!cues.length) return spokenPieces(text);
  const result = [];
  let cursor = 0;
  for (const cue of cues) {
    result.push(...spokenPieces(text.slice(cursor, cue.start)), { text: text.slice(cue.start, cue.end), cue: true });
    cursor = cue.end;
  }
  result.push(...spokenPieces(text.slice(cursor)));
  return result;
}
function spokenPieces(text) {
  const ranges = spokenRanges(text);
  const out = [];
  let cursor = 0;
  for (let i = 0; i < ranges.length; i++) {
    const { start: rawStart, end: rawEnd } = ranges[i];
    let start = rawStart, end = rawEnd;
    while (start > cursor && /[“‘"'(\[「『]/u.test(text[start - 1])) start--;
    const next = ranges[i + 1]?.start ?? text.length;
    // Opening quotes immediately before the next word belong to that word.
    let limit = next;
    while (limit > end && /[“‘"'(\[「『]/u.test(text[limit - 1])) limit--;
    if (i === ranges.length - 1) limit = next;
    for (const char of graphemes(text.slice(end, limit))) {
      if (/^[\s\p{L}\p{N}]/u.test(char)) break;
      end += char.length;
    }
    if (start > cursor) out.push({ text: text.slice(cursor, start) });
    out.push({ text: text.slice(start, end), spoken: text.slice(rawStart, rawEnd) });
    cursor = end;
  }
  if (cursor < text.length) out.push({ text: text.slice(cursor) });
  return out;
}
function makeWord(piece, doc = document) {
  const el = doc.createElement("span");
  el.className = "w";
  el.dataset.spoken = piece.spoken;
  for (const char of graphemes(piece.text)) {
    const letter = doc.createElement("span");
    letter.className = "l";
    letter.setAttribute("aria-hidden", "true");
    letter.textContent = char;
    el.append(letter);
  }
  // Keep the accessible text outside the light DOM: Blackout reads the
  // original paragraph textContent and gapFor uses the word's punctuation.
  const accessible = doc.createElement("span");
  accessible.style.display = "inline";
  const text = doc.createElement("span");
  text.style.cssText = "position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap;border:0";
  text.textContent = piece.text;
  accessible.attachShadow({ mode: "open" }).append(text);
  el.append(accessible);
  return el;
}

function springEasing(stiffness, damping) {
  let x = 0, v = 0, t = 0;
  const samples = [];
  const step = 1 / 600;
  while (t < 2) {
    for (let s = 0; s < 10; s++) { v += (-stiffness * (x - 1) - damping * v) * step; x += v * step; t += step; }
    samples.push(x);
    if (Math.abs(x - 1) < 0.002 && Math.abs(v) < 0.02) break;
  }
  samples[samples.length - 1] = 1;
  return { easing: "linear(0, " + samples.map(s => s.toFixed(4)).join(", ") + ")", duration: Math.round(t * 1000) };
}
const POP = springEasing(700, 22);
const SLAM = springEasing(900, 17);
const easeOut = u => 1 - (1 - u) * (1 - u);
// Reflow changes the coordinate system, not the clock of the spoken word.
// Keep both endpoints in the word's new geometry so the same eased fraction
// is presented on the next frame, even if the word wraps to another line.
function rebaseSweep(sweep, left, end) {
  const span = sweep.to - sweep.left;
  const from = span > 0 ? left + (sweep.from - sweep.left) / span * (end - left) : end;
  Object.assign(sweep, { left, from, to: end });
}
const sweepTimeAt = p => 1 - Math.sqrt(Math.max(0, 1 - p));
const sweepDuration = count => Math.min(300, Math.max(80, count * 17));
const delayAt = (x, from, end, duration) => end <= from ? 0 : Math.max(0, duration * sweepTimeAt((x - from) / (end - from)) - 12);
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const slow = () => Math.max(1, Number(new URLSearchParams(location.search).get("slow")) || 1);
const defaultSeed = () => Number(new URLSearchParams(location.search).get("seed") ?? 1);
function random(seed = defaultSeed()) {
  let state = Number(seed) >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) | 0;
    let t = Math.imul(state ^ state >>> 15, state | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
function chooseMiss(words, rng, language = document.documentElement.lang) {
  const morning = words.findIndex(w => w.dataset.spoken.toLowerCase() === "morning");
  if (morning >= 0) return { index: morning, heard: "afternoon" };
  if (!words.length) return { index: -1, heard: "" };
  const index = Math.min(words.length - 1, 1 + Math.floor(rng() * Math.max(1, words.length - 2)));
  const word = words[index].dataset.spoken;
  return { index, heard: /\p{Ideographic}/u.test(word) ? (word === "问" ? "说" : "问") : language.startsWith("ms") ? "salah" : "something" };
}

// All asynchronous effects belong to a single run. Cancelling its scope invalidates
// every timeout, frame and animation without touching a later run's elements.
function scope() {
  const timers = new Set(), animations = new Set(), frames = new Set();
  const factor = slow();
  let active = true, timing = true;
  return {
    get active() { return active; }, factor,
    later(fn, ms) {
      if (!active || !timing) return;
      const id = setTimeout(() => { timers.delete(id); if (active && timing) fn(); }, ms * factor);
      timers.add(id);
    },
    frame(fn) {
      if (!active) return;
      // CDP's capture playback rate changes the document/RAF clock as well
      // as WAAPI. Keep JS timers and sweeps on the same monotonic wall clock,
      // with the explicit ?slow factor applied exactly once by the caller.
      const id = requestAnimationFrame(() => { frames.delete(id); if (active) fn(performance.now()); });
      frames.add(id);
    },
    animate(el, keyframes, options) {
      if (!active) return;
      // tools/motion.mjs already slows the document's animations through CDP.
      // Apply ?slow only to JS timers/frames here; otherwise captured WAAPI
      // effects run at 1/100 speed instead of 1/10.
      const a = el.animate(keyframes, options);
      // The reference creates all fresh-letter effects in one layout pass.
      // Resolve the start on that document frame, instead of allowing a
      // delayed compositor play task to start after the JS caret has swept.
      const now = document.timeline.currentTime;
      if (typeof now === "number") a.startTime = now;
      animations.add(a);
      a.finished.then(() => animations.delete(a), () => animations.delete(a));
      return a;
    },
    haltTimers() {
      timing = false;
      for (const id of timers) clearTimeout(id);
      timers.clear();
    },
    afterAnimations(fn) {
      // A final miss can still be in its 750ms slam when the last speech
      // timer expires. Finish only after its visual effects, with the same
      // run guard as every timer.
      Promise.allSettled([...animations].map(a => a.finished)).then(() => { if (active) fn(); });
    },
    cancelAnimations() {
      for (const a of animations) a.cancel();
      animations.clear();
    },
    stop() {
      active = timing = false;
      for (const id of timers) clearTimeout(id);
      for (const id of frames) cancelAnimationFrame(id);
      for (const a of animations) a.cancel();
      timers.clear(); frames.clear(); animations.clear();
    }
  };
}
function revealLetter(run, letter, ink, delay, reduced) {
  if (reduced) {
    run.animate(letter, [{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing: "ease-out", fill: "backwards" });
    return;
  }
  run.animate(letter, [{ opacity: 0, filter: "blur(0.05em)" }, { opacity: 1, filter: "blur(0)" }], { duration: 90, delay, easing: "ease-out", fill: "backwards" });
  run.animate(letter, [{ transform: "translateY(0.12em) scale(0.8)" }, { transform: "none" }],
    { duration: POP.duration, delay, easing: POP.easing, fill: "backwards" });
  run.animate(letter, [{ color: ink }, { color: ink, offset: 0.4 }, {}], { duration: 420, delay, easing: "ease-out", fill: "backwards" });
}
function impactWord(run, word, heard, reduced, paper) {
  word.classList.remove("held");
  word.classList.add("miss", "wrong");
  word.title = 'You said “' + heard + '”';
  // CSS generated text keeps the script's textContent intact, even during a miss.
  const tag = word.ownerDocument.createElement("span");
  tag.className = "heard";
  tag.dataset.heard = paper ? "you said " + heard : heard;
  tag.setAttribute("aria-hidden", "true");
  const ul = word.ownerDocument.createElement("span");
  ul.className = "ul";
  ul.setAttribute("aria-hidden", "true");
  word.append(tag);
  if (paper) word.append(ul);
  if (reduced) return;
  run.animate(word, [{ transform: "scale(1.18)" }, { transform: "none" }], SLAM);
  run.animate(tag, [{ opacity: 0, transform: paper ? "translateY(0.4em)" : "translateY(-0.4em)" }, { opacity: 1, transform: "none" }],
    { duration: 220, delay: 100, easing: "cubic-bezier(.2,.8,.2,1)", fill: "backwards" });
  if (paper) run.animate(ul, [{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }], { duration: 240, easing: "cubic-bezier(.2,.8,.2,1)" });
}
function gapFor(word, rng, pace) {
  return 1000 / pace * (0.8 + rng() * 0.4) + (/[.,?!;:。！？；，]$/u.test(word.textContent) ? 320 : 0);
}

// Shared with blackout-scene.js: the actual word and motion primitives, not a second imitation.
export const wordMotion = { pieces, makeWord, random, chooseMiss, scope, calm, easeOut, rebaseSweep, sweepDuration, delayAt, revealLetter, impactWord, gapFor };

const runs = new WeakMap();
export function prepareScript(col) {
  const words = [];
  for (const p of col.querySelectorAll("p")) {
    const doc = p.ownerDocument;
    const walker = doc.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!node.parentElement.closest(".w, .word-cue")) nodes.push(node);
    }
    for (const node of nodes) {
      const parts = pieces(node.data);
      if (!parts.some(piece => piece.spoken || piece.cue)) continue;
      const fragment = doc.createDocumentFragment();
      for (const piece of parts) {
        if (piece.cue) {
          const cue = doc.createElement("span");
          cue.className = "word-cue";
          cue.textContent = piece.text;
          fragment.append(cue);
        } else fragment.append(piece.spoken ? makeWord(piece, doc) : piece.text);
      }
      node.replaceWith(fragment);
    }
    const paragraphWords = p.querySelectorAll(".w");
    p.dataset.words = paragraphWords.length;
    words.push(...paragraphWords);
  }
  return words;
}
// A "you said" tag above a word that is not on its paragraph's first line needs room the leading doesn't have: lower
// only that line, by exactly what the tag needs (layout geometry, so the miss's own slam transform doesn't count).
function clearTag(word, tag) {
  word.style.marginTop = "";
  const col = word.offsetParent, p = word.closest("p");
  if (!col || !p) return;
  const top = col.getBoundingClientRect().top + word.offsetTop;
  const tagTop = top - tag.offsetHeight - parseFloat(getComputedStyle(tag).marginBottom || "0");
  const range = word.ownerDocument.createRange();
  range.selectNodeContents(p);
  let above = -Infinity;
  for (const r of range.getClientRects()) if (r.height && r.bottom <= top + 1) above = Math.max(above, r.bottom);
  if (above > -Infinity && above + 2 > tagTop) word.style.marginTop = `${above + 2 - tagTop}px`;
}
function clearWord(word) {
  word.style.marginTop = "";
  word.classList.remove("said", "live", "wrong", "miss", "held");
  word.removeAttribute("title");
  for (const el of word.querySelectorAll(".heard, .ul")) el.remove();
}
export function resetScript(col) {
  runs.get(col)?.stop();
  for (const word of col.querySelectorAll(".w")) clearWord(word);
  const caret = col.querySelector(".caret");
  if (caret) { caret.classList.remove("word-caret-active"); caret.style.removeProperty("--cx"); caret.style.removeProperty("--cy"); }
}
export function playRehearsal({ col, caret, scroller, seed, wordsPerSecond = 3.2, until, onLevel, onMiss, onDone }) {
  resetScript(col);
  const all = prepareScript(col);
  // By default play the Opening (the paragraphs before the next heading).
  const first = all[0]?.closest("p");
  let last = first;
  for (let p = first?.nextElementSibling; p?.matches("p"); p = p.nextElementSibling) last = p;
  const defaultEnd = last ? all.indexOf(last.querySelector(".w:last-of-type")) : -1;
  const words = all.slice(0, Math.max(0, Math.min(all.length, (until ?? defaultEnd) + 1)));
  const run = scope(), motion = matchMedia("(prefers-reduced-motion: reduce)"), rng = random(seed), meterRng = random((seed ?? defaultSeed()) ^ 0xABCDEF);
  let reduced = motion.matches, motionVersion = 0;
  const miss = chooseMiss(words, rng, col.closest("[lang]")?.lang || document.documentElement.lang);
  let index = 0, previous, pendingMiss, started = 0, gap = 1, said = 0, wrong = 0, scrollTarget;
  const sweep = { left: 0, from: 0, to: 0, start: 0, duration: 1, y: 0 };
  let sweeping = false;
  let returnOut, returnIn;
  const returnHalf = 45;
  let geometry = [col.clientWidth, col.clientHeight, scroller.clientWidth, scroller.clientHeight].join(":");
  const observer = new ResizeObserver(() => {
    if (!run.active || !previous) return;
    const next = [col.clientWidth, col.clientHeight, scroller.clientWidth, scroller.clientHeight].join(":");
    if (next === geometry) return;
    geometry = next;
    if (reduced) positionCaret(previous);
    else {
      const left = previous.offsetLeft;
      rebaseSweep(sweep, left, left + previous.offsetWidth + 4);
      sweep.y = previous.offsetTop + (previous.offsetHeight - caret.offsetHeight) / 2;
      setCaret(sweepX(performance.now()), sweep.y);
    }
    keepVisible(previous, true);
    if (miss.index >= 0 && words[miss.index].classList.contains("miss")) fitTag(words[miss.index]);
  });
  const stop = () => {
    if (!run.active) return;
    motion.removeEventListener("change", motionChanged);
    run.stop();
    // The outgoing fade can have finished with fill:forwards before the
    // next word arrives; explicitly discard its held opacity on interruption.
    returnOut?.cancel();
    returnIn?.cancel();
    observer.disconnect();
    previous?.classList.remove("live");
    caret.classList.remove("word-caret-active");
    if (scrollTarget !== undefined) scroller.scrollTo({ top: scroller.scrollTop, behavior: "instant" });
    if (runs.get(col)?.stop === stop) runs.delete(col);
  };
  runs.set(col, { stop });
  observer.observe(col);
  observer.observe(scroller);
  const setCaret = (x, y) => {
    caret.style.setProperty("--cx", x + "px");
    caret.style.setProperty("--cy", y + "px");
  };
  // Same elapsed-time quadratic ease-out as Blackout's frame(). Sample the
  // current sweep on retarget, even when a 3D frame has delayed painting.
  function sweepX(now) {
    const u = Math.max(0, Math.min(1, (now - sweep.start) / sweep.duration));
    return sweep.from + (sweep.to - sweep.from) * easeOut(u);
  }
  function paintSweep(now) {
    if (reduced) { sweeping = false; return; }
    setCaret(sweepX(now), sweep.y);
    sweeping = now < sweep.start + sweep.duration;
    if (sweeping) run.frame(paintSweep);
  }
  function positionCaret(word) {
    const x = word.offsetLeft + word.offsetWidth + 4;
    const y = word.offsetTop + (word.offsetHeight - caret.offsetHeight) / 2;
    Object.assign(sweep, { left: word.offsetLeft, from: x, to: x, start: performance.now(), duration: 1, y });
    setCaret(x, y);
  }
  function keepVisible(word, instant = false) {
    const rect = word.getBoundingClientRect(), view = scroller.getBoundingClientRect();
    const center = rect.top + rect.height / 2 - view.top - scroller.clientTop;
    const height = scroller.clientHeight;
    if (center >= height * 0.38 && center <= height * 0.62) return;
    const target = Math.max(0, Math.min(scroller.scrollHeight - height, scroller.scrollTop + center - height * 0.5));
    if (Math.abs(target - scroller.scrollTop) < 1 || (!instant && Math.abs(target - (scrollTarget ?? -1)) < 1)) return;
    scrollTarget = target;
    scroller.scrollTo({ top: target, behavior: reduced || instant ? "instant" : "smooth" });
  }
  function fitTag(word) {
    const tag = word.querySelector(".heard");
    if (!tag) return;
    clearTag(word, tag);
    tag.style.removeProperty("--tag-shift");
    const rect = tag.getBoundingClientRect(), view = scroller.getBoundingClientRect();
    const shift = Math.max(view.left + 8 - rect.left, 0) + Math.min(view.right - 8 - rect.right, 0);
    if (shift) tag.style.setProperty("--tag-shift", shift + "px");
  }
  function motionChanged() {
    reduced = motion.matches;
    motionVersion++;
    if (!reduced) return;
    // The revealed word classes already describe the final visual state.
    // Discard the transient effects without changing the seeded speech clock.
    run.cancelAnimations();
    returnOut?.cancel();
    returnIn?.cancel();
    returnOut = returnIn = undefined;
    if (previous) {
      positionCaret(previous);
      scroller.scrollTo({ top: scroller.scrollTop, behavior: "instant" });
      scrollTarget = undefined;
      keepVisible(previous, true);
    }
    if (miss.index >= 0 && words[miss.index].classList.contains("miss")) fitTag(words[miss.index]);
  }
  function flip() {
    if (!run.active || !pendingMiss) return;
    const word = pendingMiss;
    pendingMiss = undefined;
    impactWord(run, word, miss.heard, reduced, true);
    fitTag(word);
    wrong++;
    onMiss?.(word);
  }
  function tick() {
    if (!run.active) return;
    flip();
    if (!run.active) return;
    if (index >= words.length) {
      previous?.classList.remove("live");
      // Allow the final letter colour/pop to settle before the owning UI leaves.
      run.later(() => run.afterAnimations(() => { stop(); onDone?.({ said, wrong }); }), reduced ? 120 : 420);
      return;
    }
    const word = words[index], letters = [...word.querySelectorAll(".l")];
    previous?.classList.remove("live");
    word.classList.add("live", "said");
    const held = index === miss.index;
    if (held) {
      word.classList.add("held");
      pendingMiss = word;
      run.later(() => { if (pendingMiss === word) flip(); }, 700);
    } else said++;
    const left = word.offsetLeft, width = word.offsetWidth, top = word.offsetTop;
    const end = left + width + 4;
    const sameLine = previous && previous.offsetTop === top;
    const now = performance.now();
    const from = sameLine ? sweepX(now) : left;
    const y = top + (word.offsetHeight - caret.offsetHeight) / 2;
    const duration = sweepDuration(letters.length);
    const returning = previous && !sameLine;
    const faded = returnOut && Number(getComputedStyle(caret).opacity);
    returnOut?.cancel();
    returnOut = undefined;
    caret.classList.add("word-caret-active");
    if (reduced) positionCaret(word);
    else {
      Object.assign(sweep, { left, from, to: end, start: now, duration: duration * run.factor, y });
      setCaret(from, y);
      if (!sweeping) { sweeping = true; run.frame(paintSweep); }
    }
    // The preceding word fades the caret out during its existing speech gap.
    // Relocate it at zero opacity, and fade it up while the normal sweep and
    // letter reveal begin immediately. No extra pause in the seeded cadence.
    if (returning || faded !== undefined) {
      returnIn?.cancel();
      returnIn = run.animate(caret, [{ opacity: returning ? 0 : faded }, { opacity: 1 }],
        { duration: returnHalf, easing: "ease-out", fill: "backwards" });
    }
    const ink = getComputedStyle(word).getPropertyValue(held ? "--word-held" : "--word-hot").trim() || (held ? "#7f8a83" : "#1c9a52");
    for (const letter of letters) revealLetter(run, letter, ink, delayAt(left + letter.offsetLeft + letter.offsetWidth / 2, from, end, duration), reduced);
    keepVisible(word);
    previous = word;
    index++;
    started = performance.now();
    gap = gapFor(word, rng, wordsPerSecond > 0 ? wordsPerSecond : 3.2);
    const next = words[index];
    if (next) {
      const fadeTime = Math.min(returnHalf, gap / 2);
      const version = motionVersion;
      run.later(() => {
        if (version !== motionVersion) return;
        if (next.offsetTop === word.offsetTop) return;
        returnIn?.cancel();
        returnOut = run.animate(caret, [{ opacity: 1 }, { opacity: 0 }],
          { duration: fadeTime, easing: "ease-in", fill: "forwards" });
      }, gap - fadeTime);
    }
    run.later(tick, gap);
  }
  function meter() {
    if (!run.active || index >= words.length && performance.now() - started >= gap * run.factor) return;
    const progress = Math.min(1, (performance.now() - started) / (gap * run.factor));
    const level = 0.1 + 0.8 * (1 - progress) ** 2;
    onLevel?.(Array.from({ length: 5 }, () => Math.max(0, Math.min(1, level + (meterRng() - 0.5) * 0.16))));
    run.later(meter, 80);
  }
  motion.addEventListener("change", motionChanged);
  tick();
  if (onLevel && words.length) run.later(meter, 80);
  return { stop };
}
