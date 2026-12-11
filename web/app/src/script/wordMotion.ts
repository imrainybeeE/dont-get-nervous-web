// The paper's DOM animation scope. Each run owns its WAAPI effects, frames and
// listeners; a replacement run cannot be cancelled by the previous one.
import type { WordEvent, WordState } from "./wordState.ts";

function spring(stiffness: number, damping: number): KeyframeAnimationOptions {
  let x = 0, v = 0, t = 0;
  const samples: number[] = [];
  while (t < 2) {
    for (let i = 0; i < 10; i++) {
      v += (-stiffness * (x - 1) - damping * v) / 600;
      x += v / 600;
      t += 1 / 600;
    }
    samples.push(x);
    if (Math.abs(x - 1) < 0.002 && Math.abs(v) < 0.02) break;
  }
  samples[samples.length - 1] = 1;
  return { easing: "linear(0, " + samples.map(value => value.toFixed(4)).join(", ") + ")", duration: Math.round(t * 1000) };
}
const POP = spring(700, 22);
const sweepDuration = (count: number) => Math.min(300, Math.max(80, count * 17));
const easeOut = (u: number) => 1 - (1 - u) ** 2;
const delayAt = (x: number, from: number, end: number, duration: number) =>
  end <= from ? 0 : Math.max(0, duration * (1 - Math.sqrt(Math.max(0, 1 - (x - from) / (end - from)))) - 12);
const wordClasses = ["pending", "said", "close", "unclear", "held", "miss", "skipped", "live", "passed"];

function clearWord(word: HTMLElement) {
  word.classList.remove(...wordClasses);
  word.style.marginTop = "";
  word.removeAttribute("title");
  word.querySelectorAll(".heard, .ul").forEach(node => node.remove());
  delete word.dataset.display;
  delete word.dataset.hinted;
}

function applyState(word: HTMLElement, state: WordState) {
  word.classList.remove(...wordClasses);
  word.classList.add(state.kind === "substituted" ? "miss" : state.kind);
  word.dataset.display = state.display;
  word.dataset.hinted = String(state.hinted);
}

/** Clear only the line containing the note, using the layout position of the
 * word rather than its animated slam rectangle. */
function fitTag(word: HTMLElement, tag: HTMLElement, col: HTMLElement, scroller: HTMLElement) {
  word.style.marginTop = "";
  const paragraph = word.closest("p");
  if (!paragraph) return;
  const top = col.getBoundingClientRect().top + word.offsetTop;
  const tagTop = top - tag.offsetHeight - Number.parseFloat(getComputedStyle(tag).marginBottom || "0");
  const range = word.ownerDocument.createRange();
  range.selectNodeContents(paragraph);
  let above = -Infinity;
  for (const rect of range.getClientRects()) {
    if (rect.height > 1 && rect.bottom <= top + 1) above = Math.max(above, rect.bottom);
  }
  if (above > -Infinity && above + 2 > tagTop) word.style.marginTop = (above + 2 - tagTop) + "px";
  tag.style.removeProperty("--space-tag-shift");
  const rect = tag.getBoundingClientRect(), view = scroller.getBoundingClientRect();
  const shift = Math.max(view.left + 8 - rect.left, 0) + Math.min(view.right - 8 - rect.right, 0);
  if (shift) tag.style.setProperty("--space-tag-shift", shift + "px");
}

export function createWordMotion(col: HTMLElement) {
  const doc = col.ownerDocument;
  const scroller = col.closest<HTMLElement>("#script") ?? col;
  const caret = col.querySelector<HTMLElement>(".caret");
  const words = new Map(Array.from(col.querySelectorAll<HTMLElement>("[data-word-index]"),
    el => [Number(el.dataset.wordIndex), el] as const));
  const states = new Map<number, WordState>();
  const effects = new Map<Animation, HTMLElement>();
  const media = matchMedia("(prefers-reduced-motion: reduce)");
  const calm = () => media.matches || doc.documentElement.dataset.motion === "calm";
  let reduced = calm(), stopped = false, frame = 0;
  let previous: HTMLElement | undefined;
  /** Where the take is up to. Words it jumped past (a tap ahead) are marked passed while they stay unsaid. */
  let liveAt = 0;
  let caretFade: Animation | undefined;
  let scrollTarget: number | undefined;
  const sweep = { left: 0, from: 0, to: 0, start: 0, duration: 1, y: 0 };

  function animate(owner: HTMLElement, el: HTMLElement, keyframes: Keyframe[], options: KeyframeAnimationOptions) {
    if (stopped) return;
    // Old WebKit versions don't support sampled linear easing. Preserve the
    // opacity motion and the stable final state if the spring cannot be played.
    let animation: Animation;
    try { animation = el.animate(keyframes, options); }
    catch { animation = el.animate([{ opacity: 0.5 }, { opacity: 1 }], { duration: 120, easing: "ease-out" }); }
    const now = doc.timeline.currentTime;
    if (typeof now === "number") animation.startTime = now;
    effects.set(animation, owner);
    void animation.finished.then(() => effects.delete(animation), () => effects.delete(animation));
    return animation;
  }
  function cancel(owner?: HTMLElement) {
    for (const [animation, element] of effects) {
      if (!owner || owner === element) { animation.cancel(); effects.delete(animation); }
    }
  }
  function setCaret(x: number, y: number) {
    caret?.style.setProperty("--cx", x + "px");
    caret?.style.setProperty("--cy", y + "px");
  }
  function sweepX(now: number) {
    return sweep.from + (sweep.to - sweep.from) * easeOut(Math.max(0, Math.min(1, (now - sweep.start) / sweep.duration)));
  }
  function paint() {
    frame = 0;
    if (stopped || reduced) return;
    const now = performance.now();
    setCaret(sweepX(now), sweep.y);
    if (now < sweep.start + sweep.duration) frame = requestAnimationFrame(paint);
  }
  function geometry(word: HTMLElement, end = true) {
    const left = word.offsetLeft;
    return { left, right: end ? left + word.offsetWidth + 4 : left,
      y: word.offsetTop + (word.offsetHeight - (caret?.offsetHeight ?? 0)) / 2 };
  }
  function keepVisible(word: HTMLElement, instant = false) {
    if (scroller === col) return;
    const rect = word.getBoundingClientRect(), view = scroller.getBoundingClientRect();
    const center = rect.top + rect.height / 2 - view.top - scroller.clientTop;
    const height = scroller.clientHeight;
    if (center >= height * 0.38 && center <= height * 0.62) return;
    const target = Math.max(0, Math.min(scroller.scrollHeight - height, scroller.scrollTop + center - height / 2));
    if (Math.abs(target - scroller.scrollTop) < 1 || (!instant && Math.abs(target - (scrollTarget ?? -1)) < 1)) return;
    scrollTarget = target;
    scroller.scrollTo({ top: target, behavior: reduced || instant ? "instant" : "smooth" });
  }
  function reveal(word: HTMLElement, from: number, end: number, duration: number) {
    const ink = getComputedStyle(word).getPropertyValue(word.classList.contains("held") ? "--ink-3" : "--live").trim();
    for (const letter of word.querySelectorAll<HTMLElement>(".l")) {
      if (reduced) {
        animate(word, letter, [{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing: "ease-out", fill: "backwards" });
      } else {
        const delay = delayAt(word.offsetLeft + letter.offsetLeft + letter.offsetWidth / 2, from, end, duration);
        animate(word, letter, [{ opacity: 0, filter: "blur(0.05em)" }, { opacity: 1, filter: "blur(0)" }],
          { duration: 90, delay, easing: "ease-out", fill: "backwards" });
        animate(word, letter, [{ transform: "translateY(0.12em) scale(0.8)" }, { transform: "none" }],
          { ...POP, delay, fill: "backwards" });
        animate(word, letter, [{ color: ink }, { color: ink, offset: 0.4 }, {}],
          { duration: 420, delay, easing: "ease-out", fill: "backwards" });
      }
    }
  }
  function land(word: HTMLElement, withReveal: boolean, atEnd = true) {
    previous?.classList.remove("live");
    word.classList.add("live");
    const { left, right, y } = geometry(word, atEnd);
    const now = performance.now();
    const sameLine = previous !== undefined && previous.offsetTop === word.offsetTop;
    const from = sameLine ? sweepX(now) : left;
    const duration = sweepDuration(word.querySelectorAll(".l").length);
    caret?.classList.add("word-caret-active");
    if (caretFade) caretFade.cancel();
    Object.assign(sweep, { left, from: reduced ? right : from, to: right, start: now, duration, y });
    setCaret(sweep.from, y);
    if (!reduced) {
      if (!frame) frame = requestAnimationFrame(paint);
      if (previous && !sameLine && caret) {
        caretFade = animate(caret, caret, [{ opacity: 0 }, { opacity: 1 }],
          { duration: 90, easing: "ease-out", fill: "backwards" });
      }
    }
    if (withReveal) reveal(word, from, right, duration);
    previous = word;
    keepVisible(word);
  }
  function impact(word: HTMLElement, state: WordState) {
    const ul = doc.createElement("span");
    ul.className = "ul";
    ul.setAttribute("aria-hidden", "true");
    word.append(ul);
    let tag: HTMLElement | undefined;
    if (state.kind === "substituted") {
      tag = doc.createElement("span");
      tag.className = "heard";
      tag.dataset.heard = "you said " + (state.heard ?? "");
      tag.setAttribute("aria-hidden", "true");
      word.title = "You said “" + (state.heard ?? "") + "”";
      word.append(tag);
      fitTag(word, tag, col, scroller);
      // Two wrong words side by side would print their labels over each other ("you said twoyou said two"): the
      // newest keeps its label; the older word still says what was heard in its title.
      const placed = tag.getBoundingClientRect();
      for (const other of col.querySelectorAll<HTMLElement>(".heard")) {
        if (other === tag) continue;
        const box = other.getBoundingClientRect();
        if (box.right > placed.left && box.left < placed.right && box.bottom > placed.top && box.top < placed.bottom) other.remove();
      }
    }
    if (reduced) {
      animate(word, word, [{ opacity: 0.6 }, { opacity: 1 }], { duration: 120, easing: "ease-out" });
      return;
    }
    if (tag) {
      // A wrong word shakes, ±4 px over three cycles in 260 ms (ui-plan 5), easing out.
      animate(word, word, [0, -4, 4, -3.5, 3, -2, 1, 0].map(x => ({ transform: `translateX(${x}px)` })),
        { duration: 260, easing: "ease-out" });
      animate(word, tag, [{ opacity: 0, transform: "translateY(0.4em)" }, { opacity: 1, transform: "none" }],
        { duration: 220, delay: 100, easing: "cubic-bezier(.2,.8,.2,1)", fill: "backwards" });
    }
    animate(word, ul, [{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }],
      { duration: 240, easing: "cubic-bezier(.2,.8,.2,1)" });
  }
  function refit() {
    if (stopped) return;
    for (const word of words.values()) {
      const tag = word.querySelector<HTMLElement>(".heard");
      if (tag) fitTag(word, tag, col, scroller);
    }
    if (!previous) return;
    const { left, right, y } = geometry(previous, sweep.to !== sweep.left);
    const span = sweep.to - sweep.left;
    sweep.from = span > 0 ? left + (sweep.from - sweep.left) / span * (right - left) : right;
    Object.assign(sweep, { left, to: right, y });
    setCaret(reduced ? right : sweepX(performance.now()), y);
  }
  function motionChanged() {
    const next = calm();
    if (next === reduced) return;
    reduced = next;
    if (!reduced) return;
    cancel();
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    caretFade = undefined;
    if (previous) {
      const { right, y } = geometry(previous, sweep.to !== sweep.left);
      sweep.from = sweep.to = right;
      setCaret(right, y);
      scroller.scrollTo({ top: scroller.scrollTop, behavior: "instant" });
      scrollTarget = undefined;
      keepVisible(previous, true);
    }
    refit();
  }
  media.addEventListener("change", motionChanged);
  const preference = new MutationObserver(motionChanged);
  preference.observe(doc.documentElement, { attributes: true, attributeFilter: ["data-motion"] });
  let width = col.clientWidth, fontSize = getComputedStyle(col).fontSize;
  const resize = new ResizeObserver(() => {
    const nextWidth = col.clientWidth, nextFontSize = getComputedStyle(col).fontSize;
    if (width === nextWidth && fontSize === nextFontSize) return;
    width = nextWidth;
    fontSize = nextFontSize;
    refit();
    if (previous) keepVisible(previous, true);
  });
  resize.observe(col);
  void doc.fonts?.ready.then(() => { if (!stopped) refit(); });
  return {
    apply(events: readonly WordEvent[], finished = false) {
      if (stopped) return;
      motionChanged();
      let landed = false, moved = false, liveNow: number | undefined;
      for (const event of events) {
        const { word: state } = event;
        const word = words.get(state.index);
        if (!word) continue;
        states.set(state.index, state);
        if (event.kind === "live") {
          moved = true;
          if (state.live) liveNow = state.index;
          continue;
        }
        if (event.kind === "hint") {
          word.dataset.display = state.display;
          word.dataset.hinted = String(state.hinted);
          continue;
        }
        cancel(word);
        clearWord(word);
        applyState(word, state);
        // A word behind the take that goes back to unsaid is still one it passed.
        if (state.kind === "pending" && state.index < liveAt) word.classList.add("passed");
        if (state.kind === "substituted" || state.kind === "skipped") impact(word, state);
        if (event.fresh) {
          land(word, state.kind !== "substituted" && state.kind !== "skipped");
          landed = true;
        } else if (event.healed) {
          reveal(word, word.offsetLeft, word.offsetLeft + word.offsetWidth, sweepDuration(word.querySelectorAll(".l").length));
        }
      }
      if (liveNow !== undefined && !finished) {
        // Only the stretch between where the take was and where it is now can change.
        for (let index = Math.min(liveAt, liveNow); index < Math.max(liveAt, liveNow); index++) {
          words.get(index)?.classList.toggle("passed", index < liveNow && (states.get(index)?.kind ?? "pending") === "pending");
        }
        liveAt = liveNow;
      }
      if (finished) {
        previous?.classList.remove("live");
        caret?.classList.remove("word-caret-active");
        previous = undefined;
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
      } else if (!landed && moved) {
        const current = [...states.values()].find(state => state.live);
        const word = current && words.get(current.index);
        if (word) land(word, false, false);
        else { previous?.classList.remove("live"); caret?.classList.remove("word-caret-active"); previous = undefined; }
      }
    },
    stop() {
      if (stopped) return;
      stopped = true;
      media.removeEventListener("change", motionChanged);
      preference.disconnect();
      resize.disconnect();
      cancel();
      if (frame) cancelAnimationFrame(frame);
      if (scrollTarget !== undefined) scroller.scrollTo({ top: scroller.scrollTop, behavior: "instant" });
      for (const word of words.values()) { clearWord(word); word.classList.add("pending"); }
      caret?.classList.remove("word-caret-active");
      caret?.style.removeProperty("--cx");
      caret?.style.removeProperty("--cy");
    },
  };
}
