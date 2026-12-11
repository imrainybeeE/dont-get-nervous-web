// Themes: a palette of solid colour roles for each scheme. tokens.css holds Quiet desk and everything derived
// from the roles; a theme only swaps the roles. Custom themes are made in Settings, saved on this device, and travel as
// JSON files. Every palette is checked for contrast.

export const colorRoles = [
  "desk", "slab",
  "ink", "ink2", "ink3",
  "controlEdge",
  "accent", "accentInk",
  "said", "live", "wrong", "skipped", "cue",
] as const;

export type ColorRole = (typeof colorRoles)[number];
export type Palette = Record<ColorRole, string>;
export type Scheme = "light" | "dark";

export interface Theme {
  id: string;
  name: string;
  light: Palette;
  dark: Palette;
  custom?: boolean;
}

/** `accentInk` becomes `--accent-ink`; `ink2` becomes `--ink-2`. */
export function cssVariable(role: ColorRole): string {
  return `--${role.replace(/[A-Z0-9]/g, (c) => `-${c.toLowerCase()}`)}`;
}

/** Inline style that applies a palette over the defaults in tokens.css. Derived washes follow by color-mix(). */
export function themeStyle(palette: Palette): Record<string, string> {
  return Object.fromEntries(colorRoles.map((role) => [cssVariable(role), palette[role]]));
}

/** A token's current value, for code that draws (WebGL, canvas) rather than styling with CSS. */
export function readToken(name: `--${string}`, element: Element = document.documentElement): string {
  return getComputedStyle(element).getPropertyValue(name).trim();
}

/** Reads every colour role the page is using now, so a built-in theme is exactly what tokens.css defines. */
export function currentPalette(element: Element = document.documentElement): Palette {
  return Object.fromEntries(colorRoles.map((role) => [role, readToken(cssVariable(role) as `--${string}`, element)])) as Palette;
}

/** The built-in theme: the same values as tokens.css (tokens.test.ts keeps them equal). */
export const quietDesk: Theme = {
  id: "quiet-desk",
  name: "Quiet desk",
  light: {
    desk: "#e4e8e1", slab: "#f3f4f0", ink: "#1b2620", ink2: "#4a544d", ink3: "#5d6761", controlEdge: "#66706a",
    accent: "#1d6b3e", accentInk: "#ffffff", said: "#1b2620", live: "#1d6b3e", wrong: "#b3202d", skipped: "#5d6761", cue: "#5d6761",
  },
  dark: {
    desk: "#0f110f", slab: "#1e211e", ink: "#ebf0ea", ink2: "#b3beb6", ink3: "#8c988f", controlEdge: "#7d8a81",
    accent: "#7dffb3", accentInk: "#0e1f15", said: "#ebf0ea", live: "#7dffb3", wrong: "#ff7a82", skipped: "#8c988f", cue: "#8c988f",
  },
};

/** A palette whose said/live/skipped/cue roles follow ink, accent and quiet text, with the app's wrong-word red. */
function palette(scheme: Scheme, p: Pick<Palette, "desk" | "slab" | "ink" | "ink2" | "ink3" | "controlEdge" | "accent" | "accentInk"> & { wrong?: string }): Palette {
  return { wrong: scheme === "light" ? "#b3202d" : "#ff7a82", ...p, said: p.ink, live: p.accent, skipped: p.ink3, cue: p.ink3 };
}
export const lime: Theme = { id: "lime", name: "Lime",
  light: palette("light", { desk: "#e7e9ec", slab: "#fafbf8", ink: "#141a22", ink2: "#3c4652", ink3: "#566070", controlEdge: "#606b79", accent: "#4a7a0c", accentInk: "#ffffff" }),
  dark: palette("dark", { desk: "#13170d", slab: "#1f2616", ink: "#f0f4e8", ink2: "#c0cbb0", ink3: "#98a487", controlEdge: "#8a9679", accent: "#b9e86a", accentInk: "#18220a" }),
};
export const night: Theme = { id: "night", name: "Night",
  light: palette("light", { desk: "#e6eaf2", slab: "#f7f9fc", ink: "#1a2238", ink2: "#3e4a66", ink3: "#57627d", controlEdge: "#5f6a85", accent: "#3a5ba0", accentInk: "#ffffff" }),
  dark: palette("dark", { desk: "#0e1326", slab: "#192140", ink: "#e8ecf7", ink2: "#b6c0dc", ink3: "#8d98b8", controlEdge: "#7f8aab", accent: "#a3bbff", accentInk: "#0f1630" }),
};
export const peony: Theme = { id: "peony", name: "Peony",
  // Its magenta would sit too close to the usual red, so a wrong word here is a red nearer orange.
  light: palette("light", { desk: "#ebe3e7", slab: "#f6f2f4", ink: "#271b22", ink2: "#56484f", ink3: "#695a62", controlEdge: "#73636b", accent: "#a8226a", accentInk: "#ffffff", wrong: "#bd3415" }),
  dark: palette("dark", { desk: "#1d0f18", slab: "#2c1825", ink: "#f7eaf1", ink2: "#d4b9c7", ink3: "#ab8d9d", controlEdge: "#9d7f8f", accent: "#ff8fd2", accentInk: "#2e0a1f", wrong: "#ff8a66" }),
};
export const vintagePaper: Theme = { id: "vintage-paper", name: "Vintage paper",
  light: palette("light", { desk: "#e9e2d2", slab: "#f8f4ea", ink: "#3a3029", ink2: "#5a4d40", ink3: "#6b5c4c", controlEdge: "#776755", accent: "#8a6338", accentInk: "#ffffff" }),
  dark: palette("dark", { desk: "#261d15", slab: "#33281e", ink: "#f0e6d6", ink2: "#cfc1ab", ink3: "#a99a84", controlEdge: "#998a75", accent: "#e0b47c", accentInk: "#2b1f12" }),
};
/** Black and white: said words in full ink, unsaid in grey; only wrong words keep a colour. */
export const mono: Theme = { id: "mono", name: "Mono",
  light: palette("light", { desk: "#e8e8e8", slab: "#fafafa", ink: "#0d0d0d", ink2: "#474747", ink3: "#666666", controlEdge: "#707070", accent: "#0d0d0d", accentInk: "#ffffff" }),
  dark: palette("dark", { desk: "#0b0b0b", slab: "#1c1c1c", ink: "#f5f5f5", ink2: "#bdbdbd", ink3: "#939393", controlEdge: "#858585", accent: "#f5f5f5", accentInk: "#0d0d0d" }),
};
/** Built in, in this order; Quiet desk (green) is the default. */
export const builtInThemes: readonly Theme[] = [quietDesk, lime, night, peony, vintagePaper, mono];
/** The example custom theme a new device starts with, so Create, edit, export and delete have something to show. */
export const exampleTheme: Pick<Theme, "name" | "light" | "dark"> = { name: "Sage",
  light: palette("light", { desk: "#e3e6e1", slab: "#f3f4f1", ink: "#1d231f", ink2: "#4b524d", ink3: "#5e6560", controlEdge: "#676e69", accent: "#44664f", accentInk: "#ffffff" }),
  dark: palette("dark", { desk: "#121916", slab: "#1f2924", ink: "#ecf1ed", ink2: "#b8c4bd", ink3: "#909d95", controlEdge: "#82908a", accent: "#a9d6b8", accentInk: "#142019" }),
};

// --- Contrast (WCAG 2.2) ---------------------------------------------------------------------------------------------

function channels(hex: string): [number, number, number] | undefined {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return undefined;
  const digits = match[1]!.length === 3 ? [...match[1]!].map((d) => d + d).join("") : match[1]!;
  return [0, 2, 4].map((i) => Number.parseInt(digits.slice(i, i + 2), 16) / 255) as [number, number, number];
}

function luminance(hex: string): number {
  const rgb = channels(hex);
  if (!rgb) return Number.NaN;
  const [r, g, b] = rgb.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [la, lb] = [luminance(a), luminance(b)];
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Text and controls that must stay readable, with the WCAG minimum for each, named by the theme editor's pickers. */
const checks: { text: ColorRole; on: ColorRole; minimum: number; what: string }[] = [
  { text: "ink", on: "slab", minimum: 4.5, what: "Text on Page" },
  { text: "ink2", on: "slab", minimum: 4.5, what: "Secondary text on Page (headings)" },
  { text: "ink3", on: "slab", minimum: 3, what: "Quiet text on Page (words not yet said)" },
  { text: "ink", on: "desk", minimum: 4.5, what: "Text on Background (sidebar and coach)" },
  { text: "ink2", on: "desk", minimum: 4.5, what: "Secondary text on Background (tabs and the speech name)" },
  { text: "ink3", on: "desk", minimum: 4.5, what: "Quiet text on Background (Add tab and placeholders)" },
  { text: "accentInk", on: "accent", minimum: 4.5, what: "Text on accent" },
  { text: "said", on: "slab", minimum: 4.5, what: "Said words on Page" },
  { text: "live", on: "slab", minimum: 4.5, what: "Current word on Page" },
  { text: "wrong", on: "slab", minimum: 4.5, what: "Wrong word on Page" },
  { text: "skipped", on: "slab", minimum: 3, what: "Skipped word on Page" },
  { text: "cue", on: "slab", minimum: 4.5, what: "Cues on Page" },
  { text: "accent", on: "slab", minimum: 3, what: "Accent on Page (keyboard focus)" },
  { text: "accent", on: "desk", minimum: 3, what: "Accent on Background (keyboard focus)" },
  { text: "controlEdge", on: "slab", minimum: 3, what: "Control edges on Page" },
  { text: "controlEdge", on: "desk", minimum: 3, what: "Control edges on Background" },
];

export interface ContrastProblem {
  scheme: Scheme;
  /** The colour that is too faint, and the one it sits on. */
  text: ColorRole;
  on: ColorRole;
  what: string;
  ratio: number;
  minimum: number;
}

/** Empty when the theme is readable in both schemes. */
export function contrastProblems(theme: Pick<Theme, "light" | "dark">): ContrastProblem[] {
  const problems: ContrastProblem[] = [];
  for (const scheme of ["light", "dark"] as const) {
    const palette = theme[scheme];
    for (const check of checks) {
      const ratio = contrast(palette[check.text], palette[check.on]);
      if (!(ratio >= check.minimum)) problems.push({ scheme, text: check.text, on: check.on, what: check.what, ratio, minimum: check.minimum });
    }
  }
  return problems;
}

// --- Files -----------------------------------------------------------------------------------------------------------

export function isPalette(value: unknown): value is Palette {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return colorRoles.every((role) => typeof record[role] === "string" && channels(record[role]) !== undefined);
}

/** A theme file as Settings exports it. */
export function exportTheme(theme: Theme): string {
  return JSON.stringify({ format: "dgn-theme", version: 3, name: theme.name, light: theme.light, dark: theme.dark }, null, 2);
}

export class ThemeFileError extends Error {}

/** Reads a theme file; throws ThemeFileError with a message for the student when it isn't one. */
export function importTheme(text: string, id: string): Theme {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ThemeFileError("This file isn't a theme. Theme files end in .json and come from Export in Settings.");
  }
  const file = parsed as { format?: unknown; name?: unknown; light?: unknown; dark?: unknown };
  if (file?.format !== "dgn-theme" || !isPalette(file.light) || !isPalette(file.dark)) {
    throw new ThemeFileError("This file isn't a theme, or it's missing some colours.");
  }
  const name = typeof file.name === "string" && file.name.trim() !== "" ? file.name.trim().slice(0, 40) : "Imported theme";
  return { id, name, light: pick(file.light), dark: pick(file.dark), custom: true };
}

function pick(palette: Palette): Palette {
  return Object.fromEntries(colorRoles.map((role) => [role, palette[role].toLowerCase()])) as Palette;
}
