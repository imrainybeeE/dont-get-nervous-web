import { useLayoutEffect, useState, type ReactNode } from "react";
import { CoachIcon, HintIcon, MicIcon, OutlineIcon, PauseIcon, UpIcon } from "../icons/Icons.tsx";
import { colorRoles, contrast, contrastProblems, cssVariable, currentPalette, readToken, type ColorRole, type Palette, type Scheme } from "../theme/themes.ts";
import { Button } from "../components/Button.tsx";
import styles from "./TokensGallery.module.css";

type Token = `--${string}`;
const token = (name: Token) => `var(${name})`;
const roleToken = (role: ColorRole) => cssVariable(role) as Token;
const textSizes = ["--text-xs", "--text-sm", "--text-md", "--text-lg", "--text-xl", "--text-2xl", "--text-3xl"] as const;
const weights = ["--weight-regular", "--weight-medium", "--weight-strong"] as const;
const leadings = ["--leading-tight", "--leading-snug", "--leading-body", "--leading-script"] as const;
const spaces = ["--space-1", "--space-2", "--space-3", "--space-4", "--space-5", "--space-6", "--space-7", "--space-8"] as const;
const radii = ["--radius-small", "--radius-row", "--radius-control", "--radius-card", "--radius-glass", "--radius-slab", "--radius-round"] as const;
const derived = ["--accent-soft", "--wrong-wash", "--hint", "--hover", "--me", "--lens"] as const;
const surfaces = ["desk", "slab"] as const;
const lines = [
  { lang: "en", text: "Good morning, judges. Today I want to tell you about a problem every student has, but nobody talks about." },
  { lang: "ms", text: "Selamat pagi, para hakim. Hari ini saya ingin bercakap tentang satu masalah yang dihadapi oleh setiap pelajar." },
  { lang: "zh", text: "各位评委好。今天我想谈谈一个每个学生都有，但没有人谈论的问题。" },
] as const;

// The names match the theme validator; its output, not a second set of thresholds,
// determines which rows fail. Ratios are shown even when no problems are returned.
const contrastPairs: readonly [ColorRole, ColorRole, string][] = [
  ["ink", "slab", "Script text"], ["ink2", "slab", "Script headings"],
  ["ink3", "slab", "Words not yet said (24 px and up)"],
  ["ink", "desk", "Sidebar and coach text"], ["ink2", "desk", "Tabs and the document name"],
  ["ink3", "desk", "Add tab and placeholders"], ["accentInk", "accent", "Text on the accent"],
  ["said", "slab", "Said words"], ["live", "slab", "The word being said"],
  ["wrong", "slab", "Wrong words and what was heard"], ["skipped", "slab", "Skipped words"],
  ["cue", "slab", "Stage directions"], ["accent", "slab", "Keyboard focus on the slab"],
  ["accent", "desk", "Keyboard focus on the desk"], ["controlEdge", "slab", "Control edges on the slab"],
  ["controlEdge", "desk", "Control edges on the desk"],
];

function Section({ title, detail, children }: { title: string; detail: string; children: ReactNode }) {
  return <section className={styles.section}>
    <header><h2>{title}</h2><p className={styles.muted}>{detail}</p></header>
    {children}
  </section>;
}

function Workspace() {
  return <div className={`desk ${styles.workspace}`}>
    <aside className={styles.sidebar}>
      <div className={styles.heading}><OutlineIcon /> Outline</div>
      <div className="section-label">Documents</div>
      <div className="row" aria-current="true">Science fair pitch</div>
      <div className="row">Graduation speech</div>
      <hr className="divider" />
      <div className="section-label">Outline</div>
      <div className="row" aria-current="true">Opening</div>
      <div className="row">The idea</div>
      <div className="row">Closing</div>
    </aside>
    <div className={styles.slab}>
      <article className={styles.script}>
        <div className={styles.muted}>Science fair pitch · Opening</div>
        <p>Good morning, judges.</p>
        <p>Today I want to <span className={styles.live}>tell you</span> about a <span className={styles.wrong}>problem</span> every student has, but nobody talks about.</p>
        <p className={styles.cue}>(Take a breath.)</p>
        <p>So I built a coach that listens while you rehearse.</p>
        <div className={`glass ${styles.toolbar}`} role="group" aria-label="Example rehearsal toolbar">
          <button type="button" className="seg" aria-label="Hint"><HintIcon /></button>
          <button type="button" className="seg wide"><MicIcon /> Rehearse</button>
          <button type="button" className="seg" aria-label="Pause"><PauseIcon /></button>
        </div>
      </article>
      <aside className={styles.coach}>
        <div className={styles.heading}><CoachIcon /> AI coach</div>
        <div className={styles.coachNote}>
          Try a short pause after your opening line. Give the audience a moment to listen.
        </div>
        <label className={styles.muted} htmlFor="gallery-coach">Ask your coach</label>
        <div className="glass composer"><input id="gallery-coach" placeholder="How can I improve?" /><button className="send" type="button" aria-label="Send"><UpIcon /></button></div>
      </aside>
    </div>
  </div>;
}

function ColorGallery({ palette, scheme }: { palette: Palette; scheme: Scheme }) {
  // contrastProblems checks both schemes; the current palette is intentionally
  // supplied twice, and only results for the active scheme are displayed.
  const problems = contrastProblems({ light: palette, dark: palette }).filter(p => p.scheme === scheme);
  return <>
    <div className={styles.swatchHeader}><span>Role / value</span>{surfaces.map(s => <span key={s}>{s}</span>)}</div>
    {[...colorRoles.map(roleToken), ...derived].map(name => <div className={styles.swatchRow} key={name}>
      <div className={styles.tokenLabel}><code>{name}</code><span>{readToken(name)}</span></div>
      {surfaces.map(s => <div key={s} className={styles.swatchSurface} style={{ background: token(roleToken(s)) }}>
        <span className={styles.swatch} style={{ backgroundColor: token(name) }} />
      </div>)}
    </div>)}
    <h3>Contrast · {scheme}</h3>
    <p className={styles.muted} role="status">{problems.length === 0 ? "All theme validator checks pass." : `${problems.length} theme validator checks fail.`}</p>
    <table className={styles.contrast}>
      <thead><tr><th scope="col">Pair</th><th scope="col">Ratio</th><th scope="col">Validator</th></tr></thead>
      <tbody>{contrastPairs.map(([fg, bg, what]) => {
        const problem = problems.find(p => p.what === what);
        return <tr key={what}>
          <th scope="row"><span className={styles.contrastSample} style={{ color: token(roleToken(fg)), backgroundColor: token(roleToken(bg)) }}>Aa</span> {what}<code>{roleToken(fg)} / {roleToken(bg)}</code></th>
          <td>{contrast(palette[fg], palette[bg]).toFixed(2)}:1</td>
          <td className={problem ? styles.wrong : styles.live}>{problem ? `Fail · needs ${problem.minimum}:1` : "Pass"}</td>
        </tr>;
      })}</tbody>
    </table>
  </>;
}

function TypeGallery() {
  return <>
    {textSizes.map(name => <div className={styles.typeRow} key={name}>
      <div className={styles.tokenLabel}><code>{name}</code><span>{readToken(name)}</span></div>
      <div className={styles.typeLines} style={{ fontSize: token(name) }}>
        {lines.map(line => <p key={line.lang} lang={line.lang}>{line.text}</p>)}
      </div>
    </div>)}
    <div className={styles.typeDetails}>
      <div><h3>Weight</h3>{weights.map(name => <div className={styles.typeExample} key={name}>
        <code>{name} · {readToken(name)}</code><p style={{ fontWeight: token(name) }}>Good morning, judges.</p>
      </div>)}</div>
      <div><h3>Leading</h3>{leadings.map(name => <div className={styles.typeExample} key={name}>
        <code>{name} · {readToken(name)}</code><p style={{ lineHeight: token(name) }}>Good morning, judges.<br />Today I want to tell you.</p>
      </div>)}</div>
      <div><h3>Script and tracking</h3>
        <code>--script-size · {readToken("--script-size")}</code>
        <p className={styles.scriptSize} style={{ fontSize: token("--script-size") }}>Good morning, judges.</p>
        {(["--tracking-display", "--tracking-body", "--tracking-zh"] as const).map(name => <div className={styles.typeExample} key={name}>
          <code>{name} · {readToken(name)}</code><p style={{ letterSpacing: token(name) }} lang={name === "--tracking-zh" ? "zh" : "en"}>{name === "--tracking-zh" ? "各位评委好。" : "Good morning, judges."}</p>
        </div>)}
      </div>
    </div>
  </>;
}

const variants = ["secondary", "primary", "quiet"] as const;
const states = ["Rest", "Hover", "Pressed", "Focus", "Disabled"] as const;
function ButtonGallery() {
  return <div className={styles.buttonGrid}>{variants.map(variant => <div key={variant} className={styles.buttonRow}>
    <h3>{variant}</h3><div className={styles.buttonStates}>{states.map(state => <div className={styles.buttonCell} key={state}>
      <Button variant={variant} className={state === "Hover" ? "dgn-preview-hover" : state === "Pressed" ? "dgn-preview-pressed" : state === "Focus" ? "dgn-preview-focused" : ""} disabled={state === "Disabled"}>Action</Button>
      <span className={styles.muted}>{state}</span>
    </div>)}</div>
  </div>)}</div>;
}
const motionSamples = ["panel", "lens", "logo", "menu", "toast", "pop"] as const;
function MotionGallery() {
  const [play, setPlay] = useState(0);
  return <><div className={styles.controls}><Button onClick={() => setPlay(n => n + 1)}>Replay all springs</Button></div>
    <div className={styles.motionGrid}>{motionSamples.map(name => {
      const curve = `--ease-spring-${name}` as Token, duration = `--duration-spring-${name}` as Token;
      return <div key={name}><div className={styles.tokenLabel}><code>--spring-{name}</code><span>{readToken(`--spring-${name}`)} · {readToken(duration)}</span></div>
        <div className={styles.track}><div key={play} className={`${styles.mover} ${play ? styles.travel : ""}`} style={{ animationDuration: token(duration), animationTimingFunction: token(curve) }}/></div>
      </div>;
    })}</div>
  </>;
}
const inventory: readonly { title: string; names: readonly Token[] }[] = [
  { title: "Type families and measure", names: ["--font-ui", "--font-script", "--font-zh", "--script-measure"] },
  { title: "Control dimensions", names: ["--hairline", "--focus-width", "--focus-offset", "--touch", "--tap", "--icon", "--icon-stroke", "--bevel", "--sidebar-w", "--coach-w"] },
  { title: "Motion parameters", names: ["--duration-fade", "--duration-exit", "--duration-quick", "--ease-out", "--ease-exit", "--spring-shake", "--spring-recede", "--duration-morph"] },
  { title: "Stacking order", names: ["--z-base", "--z-row", "--z-slab", "--z-glass", "--z-menu", "--z-toast", "--z-dialog", "--z-blackout"] },
  { title: "Glass", names: ["--glass-top", "--glass-bottom", "--glass-solid", "--glass-dense", "--glass-rim", "--glass-shadow", "--glass-sheen", "--glass-blur", "--glass-blur-dense", "--lg-tint", "--lg-shadow", "--lens", "--lens-press"] },
];

function initialScheme(): Scheme {
  const query = new URLSearchParams(window.location.search).get("scheme");
  return query === "dark" || query === "light" ? query : document.documentElement.dataset.scheme === "dark" ? "dark" : "light";
}

export function TokensGallery() {
  const [scheme, setScheme] = useState(initialScheme);
  const [palette, setPalette] = useState<Palette>();
  const root = document.documentElement;

  useLayoutEffect(() => {
    const previousScheme = root.getAttribute("data-scheme");
    return () => {
      if (previousScheme === null) root.removeAttribute("data-scheme");
      else root.setAttribute("data-scheme", previousScheme);
    };
  }, [root]);
  useLayoutEffect(() => {
    root.dataset.scheme = scheme;
    setPalette(currentPalette());
  }, [root, scheme]);

  return <main className={`desk ${styles.gallery}`}>
    <header className={styles.pageHeader}>
      <div><p className={styles.eyebrow}>Design system / v3</p><h1>Token gallery</h1><p className={styles.muted}>Quiet desk · live material and interaction reference</p></div>
      <div className={styles.controls} role="group" aria-label="Colour scheme">
        {(["light", "dark"] as const).map(choice => <button key={choice} type="button" className="glass seg" aria-pressed={scheme === choice} onClick={() => setScheme(choice)}>{choice === "light" ? "Light" : "Dark"}</button>)}
      </div>
    </header>
    <Section title="Materials in context" detail="Quiet desk · script slab · floating glass">
      <Workspace />
    </Section>
    {palette && <Section title="Colour roles" detail="The same swatch on desk and slab. Values are read from the live root."><ColorGallery palette={palette} scheme={scheme} /></Section>}
    <Section title="Type scale" detail="The same script in English, Malay and Chinese at every interface size."><TypeGallery /></Section>
    <Section title="Spacing and radii" detail="Physical sizes, drawn with the tokens themselves.">
      <div className={styles.scaleGrid}>
        <div><h3>Spacing</h3>{spaces.map(name => <div className={styles.scaleRow} key={name}><div className={styles.tokenLabel}><code>{name}</code><span>{readToken(name)}</span></div><span className={styles.spaceBar} style={{ width: token(name), height: token(name) }} /></div>)}</div>
        <div><h3>Corner radii</h3>{radii.map(name => <div className={styles.scaleRow} key={name}><div className={styles.tokenLabel}><code>{name}</code><span>{readToken(name)}</span></div><span className={styles.radiusTile} style={{ borderRadius: token(name) }} /></div>)}</div>
      </div>
    </Section>
    <Section title="Buttons and states" detail="Hover and focus are staged for comparison; all buttons also retain the real primitive interactions.">
      <ButtonGallery />
    </Section>
    <Section title="Motion" detail="Compare the six springs over the same distance.">
      <MotionGallery />
    </Section>
    <Section title="Token inventory" detail="Supporting dimensions, physics, layers and material definitions.">
      <div className={styles.inventory}>{inventory.map(group => <div key={group.title}><h3>{group.title}</h3><dl>{group.names.map(name => <div key={name}><dt><code>{name}</code></dt><dd>{readToken(name)}</dd></div>)}</dl></div>)}</div>
    </Section>
  </main>;
}
