// The unbound Blackout scene: port of blackout-final/main.ts's line layout,
// sweep/glide integrator, distance dim, impact and light/dark transition.
import { wordMotion as m } from "./rehearse.js";
import { Sparks } from "./sparks.js";

let activeScene;
export function openBlackout({ text, seed, onClose, onLeave }) {
  if (activeScene) return activeScene;
  const previousFocus = document.activeElement;
  const run = m.scope(), motion = matchMedia("(prefers-reduced-motion: reduce)"), rng = m.random(seed);
  let reduced = motion.matches, motionVersion = 0;
  const overlay = document.createElement("div");
  overlay.className = "bo-scene";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", "Blackout rehearsal. Press Escape or use Exit to leave.");
  overlay.tabIndex = -1;
  overlay.innerHTML = '<div class="bo-stage"><canvas class="bo-sparks" aria-hidden="true"></canvas><div class="bo-line"><div class="bo-track"><span class="bo-caret"></span></div></div></div><div class="bo-flash" aria-hidden="true"></div><button type="button" class="bo-exit">Exit</button>';
  const stage = overlay.querySelector(".bo-stage"), line = overlay.querySelector(".bo-line");
  const track = overlay.querySelector(".bo-track"), caret = overlay.querySelector(".bo-caret"), flash = overlay.querySelector(".bo-flash");
  const exitButton = overlay.querySelector(".bo-exit");
  const sparks = new URLSearchParams(location.search).get("sparks") !== "off"
    ? new Sparks(overlay.querySelector(".bo-sparks")) : null;
  const fontPx = () => parseFloat(getComputedStyle(track).fontSize);
  const lineY = () => { const r = line.getBoundingClientRect(); return r.top + r.height / 2; };
  const color = name => getComputedStyle(overlay).getPropertyValue(name).trim();
  let exitTimer;
  const passage = String(text ?? "").replace(/^\s*#+[^\n\r]*$/gm, "");
  const parts = m.pieces(passage);
  const spoken = parts.filter(p => p.spoken);
  const words = spoken.map(p => m.makeWord(p));
  const han = spoken.filter(p => /\p{Ideographic}/u.test(p.spoken)).length;
  if (han && han === spoken.length) track.classList.add("zh");
  else if (han) {
    // Retain the reference's Latin and Han spacing within a mixed-language
    // line, rather than collapsing every English space to the Han gap.
    track.classList.add("mixed");
    let at = 0;
    for (let i = 0; i < parts.length; i++) {
      if (!parts[i].spoken) continue;
      const word = words[at++];
      const next = parts[i + 1];
      if (/\p{Ideographic}/u.test(parts[i].spoken)) word.classList.add("bo-han");
      if (next?.spoken && /\p{Ideographic}/u.test(parts[i].spoken + next.spoken)) word.classList.add("bo-tight");
    }
  }
  const miss = m.chooseMiss(words, rng, document.querySelector("#col")?.lang || document.documentElement.lang);
  const anchorX = () => Math.round(innerWidth * (innerWidth < 700 ? 0.7 : 0.6));
  const glide = { x: anchorX(), v: 0, target: anchorX() };
  const sweep = { left: 0, from: 0, to: 0, start: 0, duration: 1, x: 0 };
  const visible = [];
  let index = 0, frameId = false, lastFrame = 0, dimVersion = 0, pendingMiss, closing = false;
  let trackFade, fadingOut = false, reducedStarted = false;
  const calmHalf = 70;
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  activeScene = promise;

  function paint() {
    track.style.transform = "translate3d(" + glide.x.toFixed(2) + "px,0,0)";
    caret.style.transform = "translate3d(" + sweep.x.toFixed(2) + "px,0,0)";
  }
  function frame(now) {
    if (reduced) { frameId = false; return; }
    let dt = Math.min(0.05, (now - lastFrame) / 1000) / run.factor;
    lastFrame = now;
    const [k, c] = [520, 40];
    while (dt > 0) {
      const h = Math.min(dt, 1 / 240);
      glide.v += (-k * (glide.x - glide.target) - c * glide.v) * h;
      glide.x += glide.v * h;
      dt -= h;
    }
    const u = Math.min(1, (now - sweep.start) / sweep.duration);
    sweep.x = sweep.from + (sweep.to - sweep.from) * m.easeOut(Math.max(0, u));
    const settled = Math.abs(glide.x - glide.target) < 0.05 && Math.abs(glide.v) < 0.05 && u >= 1;
    if (settled) glide.x = glide.target;
    paint();
    frameId = !settled;
    if (frameId) run.frame(frame);
  }
  function kick() {
    if (reduced) { fadeTrack(); return; }
    if (!frameId) { frameId = true; lastFrame = performance.now(); run.frame(frame); }
  }
  function fadeTrack() {
    if (!visible.length || closing || fadingOut) return;
    const commit = () => {
      if (!run.active || closing) return;
      // The new position and distance dimming are committed only at zero
      // opacity. No visible travelling-line or caret translation in calm mode.
      track.style.opacity = "0";
      trackFade?.cancel();
      glide.x = glide.target;
      sweep.x = sweep.to;
      paint();
      dimByDistance(sweep.to);
      track.style.opacity = "1";
      trackFade = run.animate(track, [{ opacity: 0 }, { opacity: 1 }],
        { duration: reducedStarted ? calmHalf : calmHalf * 2, easing: "ease-out", fill: "backwards" });
      reducedStarted = true;
      fadingOut = false;
    };
    if (!reducedStarted) { commit(); return; }
    const opacity = Number(getComputedStyle(track).opacity);
    trackFade?.cancel();
    fadingOut = true;
    trackFade = run.animate(track, [{ opacity }, { opacity: 0 }],
      { duration: calmHalf, easing: "ease-in", fill: "forwards" });
    trackFade.finished.then(commit, () => {});
  }
  function glideTarget(word, end) {
    let target = anchorX() - end;
    if (word && word.offsetLeft + target < 16) target = Math.min(16 - word.offsetLeft, innerWidth - 24 - end);
    return target;
  }
  function dimByDistance(end) {
    const reach = anchorX();
    for (const word of visible) {
      const d = (end - (word.offsetLeft + word.offsetWidth)) / reach;
      if (d > 1.3) { word.style.visibility = "hidden"; continue; }
      word.style.visibility = "";
      const base = Math.max(0.1, 0.74 - 0.62 * d);
      const opacity = d <= 0.02 ? 1 : word.classList.contains("miss") ? Math.max(base, 1 - 0.3 * d) : base;
      word.style.opacity = opacity.toFixed(3);
    }
  }
  function layout(word) {
    if (reduced) word.style.visibility = "hidden";
    track.insertBefore(word, caret);
    visible.push(word);
    const left = word.offsetLeft, width = word.offsetWidth, end = left + width + 4;
    const letters = [...word.querySelectorAll(".l")];
    const duration = reduced ? 1 : m.sweepDuration(letters.length);
    if (end !== sweep.to) Object.assign(sweep, { left, from: sweep.x, to: end, start: performance.now(), duration: duration * run.factor });
    glide.target = glideTarget(word, end);
    kick();
    if (reduced) return; // The track's opacity transition reveals the word.
    for (const letter of letters) {
      m.revealLetter(run, letter, word.classList.contains("held") ? "#7f8a83" : "#7dffb3",
        m.delayAt(left + letter.offsetLeft + letter.offsetWidth / 2, sweep.from, end, duration), reduced);
    }
    // The static demo has said and held/miss words; retain the reference's
    // smaller burst for a close word if that verdict is supplied.
    if (sparks && !word.classList.contains("held") && !word.classList.contains("miss")) {
      const delay = m.delayAt(left + width, sweep.from, end, duration);
      const version = motionVersion;
      run.later(() => {
        if (closing || reduced || version !== motionVersion || !word.isConnected) return;
        const px = fontPx(), w = word.offsetWidth;
        sparks.burst(glide.target + word.offsetLeft + w / 2, lineY() + px * 0.12, {
          count: word.classList.contains("close") ? 5 : 9, color: color("--caret"),
          speed: px * 5.5, spreadX: w * 0.6, gravity: px * 13, up: 0.45, size: 2.2, life: 0.4
        });
      }, delay + 60);
    }
    const version = ++dimVersion;
    run.later(() => { if (version === dimVersion) dimByDistance(sweep.to); }, reduced ? 0 : duration + 60);
  }
  function impact(word) {
    m.impactWord(run, word, miss.heard, reduced, false);
    run.animate(flash, [{ opacity: 0 }, { opacity: 1, offset: 0.2 }, { opacity: 0 }],
      { duration: reduced ? 140 : 320, easing: "ease-out" });
    if (reduced) return;
    const a = 10;
    run.animate(stage, [
      { transform: "translate3d(0,0,0)" },
      { transform: "translate3d(" + -a + "px," + a * 0.25 + "px,0)", offset: 0.1 },
      { transform: "translate3d(" + a * 0.8 + "px," + -a * 0.2 + "px,0)", offset: 0.24 },
      { transform: "translate3d(" + -a * 0.5 + "px," + a * 0.12 + "px,0)", offset: 0.4 },
      { transform: "translate3d(" + a * 0.28 + "px,0,0)", offset: 0.58 },
      { transform: "translate3d(" + -a * 0.12 + "px,0,0)", offset: 0.78 },
      { transform: "translate3d(0,0,0)" }
    ], { duration: 300, easing: "linear" });
    const pad = 0.16 * parseFloat(getComputedStyle(track).fontSize);
    const ripple = document.createElement("span");
    ripple.className = "bo-ripple";
    const width = word.offsetWidth + pad * 2, height = word.offsetHeight + pad * 0.6;
    Object.assign(ripple.style, { left: word.offsetLeft - pad + "px", top: word.offsetTop - pad * 0.3 + "px", width: width + "px", height: height + "px" });
    track.insertBefore(ripple, caret);
    run.animate(ripple, [{ opacity: 0.95, transform: "scale(1)" },
      { opacity: 0, transform: "scale(" + (1 + 68 / width) + "," + (1 + 68 / height) + ")" }],
      { duration: 460, easing: "cubic-bezier(.1,.7,.2,1)" }).finished.then(() => ripple.remove(), () => ripple.remove());
    const px = fontPx(), w = word.offsetWidth;
    sparks?.burst(glide.target + word.offsetLeft + w / 2, lineY(), {
      count: 12, color: color("--wrong"), speed: px * 8,
      spreadX: w * 0.8, gravity: px * 20, up: 0.2, size: 2.6, life: 0.5
    });
  }
  function flip() {
    if (!pendingMiss) return;
    const word = pendingMiss;
    pendingMiss = undefined;
    if (reduced) { impact(word); return; }
    // As in the reference's queueFlip(), settle the verdict now but emit
    // after layout has retargeted the line to the newly reached word.
    word.classList.remove("held");
    word.classList.add("miss", "wrong");
    run.frame(() => { if (!closing) impact(word); });
  }
  function step() {
    flip();
    if (index >= words.length) { run.later(close, reduced ? 0 : 700); return; }
    const word = words[index];
    if (index === miss.index) {
      word.classList.add("held");
      pendingMiss = word;
      run.later(() => { if (pendingMiss === word) flip(); }, 700);
    }
    layout(word);
    index++;
    run.later(step, m.gapFor(word, rng, 3.2));
  }
  function resize() {
    sparks?.resize();
    if (closing) return;
    const word = visible.at(-1), end = word ? word.offsetLeft + word.offsetWidth + 4 : 0;
    if (word) m.rebaseSweep(sweep, word.offsetLeft, end);
    glide.target = glideTarget(word, end);
    kick();
    if (!reduced) dimByDistance(end);
  }
  function motionChanged() {
    reduced = motion.matches;
    motionVersion++;
    dimVersion++;
    if (reduced) {
      sparks?.clear();
      // Finish only the moving effects; the overlay and line fades are safe.
      // Canceling a ripple animation also removes its temporary element.
      for (const el of [stage, ...track.querySelectorAll(".w, .l, .heard, .bo-ripple")]) {
        for (const animation of el.getAnimations()) animation.cancel();
      }
      glide.v = 0;
      if (!closing && visible.length) {
        reducedStarted = true;
        fadeTrack();
      }
    } else if (!closing) {
      trackFade?.cancel();
      fadingOut = reducedStarted = false;
      track.style.opacity = "1";
      for (const word of visible) word.style.visibility = "";
      dimByDistance(sweep.to);
      if (visible.length) kick();
    }
  }
  function key(event) {
    if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key === "Escape") close();
      else if (!closing) exitButton.focus({ preventScroll: true });
    }
  }
  function trap(event) {
    if (!overlay.contains(event.target)) (closing ? overlay : exitButton).focus({ preventScroll: true });
  }
  function showExit() {
    if (closing) return;
    clearTimeout(exitTimer);
    exitButton.classList.add("shown");
    if (document.activeElement !== exitButton) {
      exitTimer = setTimeout(() => exitButton.classList.remove("shown"), 2500);
    }
  }
  function exitBlur() {
    if (closing) return;
    clearTimeout(exitTimer);
    // The active element during a blur event varies between engines.
    exitTimer = setTimeout(() => exitButton.classList.remove("shown"), 2500);
  }
  function overlayClick(event) {
    if (exitButton.contains(event.target)) close();
    else showExit();
  }
  // Preserve pre-existing inert state: A1 owns workspace inertness, but other
  // siblings (e.g. the prototype switcher) must also be inaccessible here.
  const siblings = [...document.body.children].filter(el => !el.inert);
  for (const el of siblings) el.inert = true;
  document.body.append(overlay);
  overlay.focus({ preventScroll: true });
  document.addEventListener("keydown", key, true);
  document.addEventListener("focusin", trap, true);
  overlay.addEventListener("click", overlayClick);
  exitButton.addEventListener("focus", showExit);
  exitButton.addEventListener("blur", exitBlur);
  motion.addEventListener("change", motionChanged);
  showExit();
  sparks?.resize();
  window.addEventListener("resize", resize);
  paint();
  if (reduced) track.style.opacity = "0";
  line.style.opacity = "0";
  const dim = reduced ? 140 : 450;
  const entry = run.animate(overlay, [{ opacity: 0 }, { opacity: 1 }], { duration: dim, easing: "cubic-bezier(.45,0,.25,1)" });
  let lineEntry;
  run.later(() => {
    line.style.opacity = "1";
    lineEntry = run.animate(line, [{ opacity: 0 }, { opacity: 1 }], { duration: reduced ? 140 : 200, easing: "ease-out" });
    step();
  }, dim);

  function close() {
    if (closing) return promise;
    closing = true;
    clearTimeout(exitTimer);
    exitButton.classList.remove("shown");
    const opacity = getComputedStyle(overlay).opacity, lineOpacity = getComputedStyle(line).opacity;
    // Stop new words, but let the existing letter/miss and glide effects settle
    // through the fade as in Blackout. Freeze only the superseded entry fades.
    run.haltTimers();
    entry.cancel();
    lineEntry?.cancel();
    overlay.style.opacity = opacity;
    line.style.opacity = lineOpacity;
    const exit = m.scope();
    exit.animate(line, [{ opacity: lineOpacity }, { opacity: 0 }], { duration: reduced ? 140 : 220, easing: "ease-in", fill: "forwards" });
    const rise = exit.animate(overlay, [{ opacity }, { opacity: 0 }], { duration: reduced ? 140 : 650, delay: reduced ? 0 : 120, easing: "cubic-bezier(.3,0,.2,1)", fill: "forwards" });
    const finish = () => {
      run.stop();
      sparks?.destroy();
      trackFade?.cancel();
      exit.stop();
      window.removeEventListener("resize", resize);
      document.removeEventListener("keydown", key, true);
      document.removeEventListener("focusin", trap, true);
      overlay.removeEventListener("click", overlayClick);
      exitButton.removeEventListener("focus", showExit);
      exitButton.removeEventListener("blur", exitBlur);
      motion.removeEventListener("change", motionChanged);
      overlay.remove();
      for (const el of siblings) el.inert = false;
      activeScene = undefined;
      // Restore before onClose: that callback may synchronously open a new
      // scene, in which case the old scene must not steal its focus.
      if (previousFocus?.isConnected && !previousFocus.closest("[inert]")) previousFocus.focus({ preventScroll: true });
      try { onClose?.(); } finally { resolve(); }
    };
    rise.finished.then(finish, finish);
    onLeave?.();
    return promise;
  }
  return promise;
}
