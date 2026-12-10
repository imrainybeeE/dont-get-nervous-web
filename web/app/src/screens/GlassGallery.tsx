import { useLayoutEffect, useRef } from "react";
import type { CSSProperties } from "react";
import { useLiquidGlass } from "../glass/useLiquidGlass.ts";
import { liquidSupported } from "../glass/liquidGlass.ts";
import { RehearseIcon, MicIcon, CoachIcon, MoreIcon } from "../icons/Icons.tsx";
import { quietDesk, themeStyle } from "../theme/themes.ts";
import type { Scheme } from "../theme/themes.ts";
import styles from "./GlassGallery.module.css";

const variants = [
  { id: "light", label: "Light", icon: RehearseIcon, tint: "var(--accent)", strength: "var(--tint-light)", ink: "var(--ink)" },
  { id: "medium", label: "Medium", icon: RehearseIcon, tint: "var(--accent)", strength: "var(--tint-medium)", ink: "var(--ink)" },
  { id: "strong", label: "Strong", icon: RehearseIcon, tint: "var(--accent)", strength: "var(--tint-strong)", ink: "var(--accent-ink)" },
  { id: "red", label: "Record", icon: MicIcon, tint: "var(--wrong)", strength: "var(--tint-red)", ink: "var(--ink)" },
  { id: "blue", label: "Coach", icon: CoachIcon, tint: "var(--tint-blue-color)", strength: "var(--tint-blue)", ink: "var(--ink)" },
  { id: "smoke", label: "More", icon: MoreIcon, tint: "var(--ink)", strength: "var(--tint-smoke-strength)", ink: "var(--ink)" },
] as const;
const surfaces = [
  { id: "desk", title: "Desk", note: "Quiet ground" },
  { id: "slab", title: "Script", note: "Scroll the words" },
  { id: "marble", title: "Marble", note: "Procedural stone" },
] as const;
type Surface = typeof surfaces[number];
type Variant = typeof variants[number];

function TintPair({ variant, surface, scheme }: { variant: Variant; surface: Surface; scheme: Scheme }) {
  const Icon = variant.icon;
  const tintStyle = { "--tint": variant.tint, "--tint-strength": variant.strength, "--tint-ink": variant.ink } as CSSProperties;
  const accessibleName = `${variant.label}, ${surface.title}, ${scheme}`;
  return <div className={styles.pair} data-variant={variant.id} style={tintStyle}>
    <button type="button" className={`glass glass--tint ${styles.pill}`} data-liquid="" aria-label={accessibleName}>
      <Icon /><span>{variant.label}</span>
    </button>
    <button type="button" className={`glass glass--tint ${styles.circle}`} data-liquid="" aria-label={`${accessibleName}, icon only`}>
      <Icon />
    </button>
  </div>;
}

function SurfaceColumn({ surface, scheme }: { surface: Surface; scheme: Scheme }) {
  const script = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (script.current) script.current.scrollTop = 48;
  }, []);
  return <section className={styles.column} aria-label={surface.title}>
    <div className={styles.columnHead}><h3>{surface.title}</h3><p>{surface.note}</p></div>
    <div className={`${styles.surface} ${styles[surface.id]}`} data-surface={surface.id}>
      {surface.id === "slab" && <div className={styles.script} ref={script} tabIndex={0} aria-label="Sample script, scroll to move words under glass">
        <p>Good morning, everyone. Every speech starts with an idea.</p>
        <p>We learn to trust our own voice, one sentence at a time.</p>
        <p>When the words disappear, the meaning stays with us.</p>
        <p>Take the next step. The story is yours to tell.</p>
        <p>Practice with care. Listen, remember, and try again.</p>
      </div>}
      <div className={styles.samples}>{variants.map(variant =>
        <TintPair key={variant.id} variant={variant} surface={surface} scheme={scheme} />
      )}</div>
    </div>
  </section>;
}

function SchemeSheet({ scheme, scoped }: { scheme: Scheme; scoped: boolean }) {
  return <section className={styles.sheet} data-glass-scheme={scoped ? scheme : undefined}
    data-preview-scheme={scheme} style={scoped ? themeStyle(quietDesk[scheme]) as CSSProperties : undefined}
    aria-label={`${scheme} material samples`}>
    <header className={styles.sheetHead}><h2>{scheme === "light" ? "Light" : "Dark"}</h2><span>Quiet desk · 6 tints</span></header>
    <div className={styles.columns}>{surfaces.map(surface => <SurfaceColumn key={surface.id} surface={surface} scheme={scheme} />)}</div>
    <div className={styles.legend}><span>01–03 Accent / light, medium, strong</span><span>04 Red · 05 Blue-grey · 06 Smoke</span></div>
  </section>;
}

export function GlassGallery() {
  useLiquidGlass();
  const query = new URLSearchParams(location.search);
  const single = query.get("view") === "single";
  const scheme: Scheme = query.get("scheme") === "dark" || (query.get("scheme") !== "light" && matchMedia("(prefers-color-scheme: dark)").matches) ? "dark" : "light";
  return <main className={styles.gallery}>
    <header className={styles.heading}>
      <div><p className={styles.eyebrow}>Material studies / 01</p><h1>Tinted liquid glass</h1>
        <p>Six treatments, three surfaces. Hover or press the glass; scroll the script behind it.</p></div>
      <div className={styles.navigation}><span>{liquidSupported() ? "SVG refraction" : "Frosted / solid fallback"}</span>
        <nav aria-label="Gallery view">
          <a href="?view=both#/glass" aria-current={!single ? "page" : undefined}>Compare</a>
          <a href="?scheme=light&view=single#/glass" aria-current={single && scheme === "light" ? "page" : undefined}>Light</a>
          <a href="?scheme=dark&view=single#/glass" aria-current={single && scheme === "dark" ? "page" : undefined}>Dark</a>
        </nav>
      </div>
    </header>
    <div className={`${styles.sheets} ${single ? styles.single : ""}`}>
      {(single ? [scheme] : (["light", "dark"] as const)).map(value => <SchemeSheet key={value} scheme={value} scoped={!single} />)}
    </div>
    <footer className={styles.foot}>Pill + 44 px circle · Actual app glass engine · No external imagery</footer>
  </main>;
}
