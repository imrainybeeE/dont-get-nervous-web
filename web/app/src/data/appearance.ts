import { useSyncExternalStore } from "react";
import {
  quietDesk, builtInThemes, themeStyle, contrastProblems, importTheme, exportTheme, ThemeFileError,
  type Theme, type Palette, type Scheme, type ContrastProblem,
} from "../theme/themes.ts";
import { shortTitle } from "./shortTitle.ts";

export type { Theme, Palette, Scheme, ContrastProblem };
export type SchemeChoice = Scheme | "system";
export type TextSize = 1 | 2 | 3 | 4 | 5;
export type MotionChoice = "full" | "calm";
export interface AppearancePreferences {
  scheme: SchemeChoice;
  lightThemeID: string;
  darkThemeID: string;
  textSize: TextSize;
  motion: MotionChoice;
  screenShake: boolean;
  particles: boolean;
  sounds: boolean;
  blackoutHints: boolean;
  sidebarOpen: boolean;
  coachOpen: boolean;
}
export interface AppearanceSnapshot extends Readonly<AppearancePreferences> {
  readonly themes: readonly Theme[];
  readonly theme: Theme;
  /** Derived id of the active theme, never a saved preference. */
  readonly themeID: string;
  readonly resolvedScheme: Scheme;
  readonly calmMotion: boolean;
  /** The live change still applies, but won't survive a reload if storage failed. */
  readonly persistenceError: string | undefined;
}
export const defaultAppearance: Readonly<AppearancePreferences> = Object.freeze({
  scheme: "light", lightThemeID: quietDesk.id, darkThemeID: quietDesk.id, textSize: 3, motion: "full",
  // Juice on, sound off (the microphone hears the speakers), and nothing appears by itself in Blackout.
  screenShake: true, particles: true, sounds: false, blackoutHints: false,
  sidebarOpen: true, coachOpen: true,
});
export const appearanceStorageKey = "dgn.appearance";
// A record without a version saved the default "system" with every change, so its scheme was never a choice.
const recordVersion = 2;

type StorageAccess = Pick<Storage, "getItem" | "setItem">;
type RemovalStorage = Pick<Storage, "getItem"> & Partial<Pick<Storage, "removeItem">>;
type Media = Pick<MediaQueryList, "matches" | "addEventListener" | "removeEventListener">;
type Root = Pick<HTMLElement, "dataset" | "style">;
export interface AppearanceEnvironment {
  storage?: StorageAccess;
  dark?: Media;
  reduced?: Media;
  root?: Root;
  makeID?: () => string;
  storageEvents?: Pick<EventTarget, "addEventListener" | "removeEventListener">;
}
function browserStorage(): StorageAccess | undefined {
  try { return globalThis.localStorage; } catch { return undefined; }
}
function browserEnvironment(): AppearanceEnvironment {
  return {
    storage: browserStorage(), dark: globalThis.matchMedia?.("(prefers-color-scheme: dark)"),
    reduced: globalThis.matchMedia?.("(prefers-reduced-motion: reduce)"),
    root: globalThis.document?.documentElement,
    storageEvents: globalThis.window,
  };
}
function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}
function preferences(value: unknown): AppearancePreferences {
  const v = record(value);
  const p = { ...defaultAppearance };
  if (v.scheme === "system" || v.scheme === "light" || v.scheme === "dark") p.scheme = v.scheme;
  if (typeof v.lightThemeID === "string") p.lightThemeID = v.lightThemeID;
  if (typeof v.darkThemeID === "string") p.darkThemeID = v.darkThemeID;
  // Only old records without either selection use the former shared id.
  if (!("lightThemeID" in v) && !("darkThemeID" in v) && typeof v.themeID === "string") {
    p.lightThemeID = p.darkThemeID = v.themeID;
  }
  if (v.textSize === 1 || v.textSize === 2 || v.textSize === 3 || v.textSize === 4 || v.textSize === 5) p.textSize = v.textSize;
  if (v.motion === "full" || v.motion === "calm") p.motion = v.motion;
  else if (v.calmMotion === true) p.motion = "calm"; // legacy preference
  for (const key of ["screenShake", "particles", "sounds", "blackoutHints", "sidebarOpen", "coachOpen"] as const) {
    if (typeof v[key] === "boolean") p[key] = v[key];
  }
  return p;
}
function immutableTheme(theme: Theme): Theme {
  return Object.freeze({ ...theme, light: Object.freeze({ ...theme.light }), dark: Object.freeze({ ...theme.dark }) });
}
const builtIns = Object.freeze(builtInThemes.map(immutableTheme));
export class ThemeContrastError extends Error {
  readonly problems: readonly ContrastProblem[];
  constructor(problems: readonly ContrastProblem[]) {
    super(problems.map(p => `${p.scheme}: ${p.what} (${p.ratio.toFixed(2)}:1, needs ${p.minimum}:1)`).join("; "));
    this.problems = problems;
    this.name = "ThemeContrastError";
  }
}
function readable(theme: Theme): Theme {
  const problems = contrastProblems(theme);
  if (problems.length) throw new ThemeContrastError(problems);
  return immutableTheme(theme);
}
export interface ThemeDraft { name: string; light: Palette; dark: Palette }

/** "Night (copy)", then "Night (copy 2)" and on, as speeches are named; a copy of a copy counts from the original's name. */
export function copyName(name: string, taken: readonly string[]): string {
  const names = new Set(taken.map(each => each.toLocaleLowerCase()));
  const base = name.replace(/ \(copy(?: \d+)?\)$/u, "");
  for (let n = 1; ; n++) {
    // A long name is cut at a word (as titles are), not mid-word, to fit the 40-character limit with its tag.
    const suffix = n === 1 ? " (copy)" : ` (copy ${n})`, candidate = shortTitle(base, 40 - suffix.length) + suffix;
    if (!names.has(candidate.toLocaleLowerCase())) return candidate;
  }
}

/** The device store owns preferences and custom palettes; React only subscribes. */
export class AppearanceData {
  #preferences: AppearancePreferences = { ...defaultAppearance };
  #custom: Theme[] = [];
  #snapshot: AppearanceSnapshot;
  #listeners = new Set<() => void>();
  readonly #env: AppearanceEnvironment;
  #schemeOverride: Scheme | undefined;
  #persistenceError: string | undefined;
  constructor(env: AppearanceEnvironment = browserEnvironment()) {
    this.#env = env;
    this.#load();
    this.#snapshot = this.#build();
    env.dark?.addEventListener("change", this.#mediaChanged);
    env.reduced?.addEventListener("change", this.#mediaChanged);
    env.storageEvents?.addEventListener("storage", this.#storageChanged);
    this.#apply();
  }
  #load(): void {
    let saved: Record<string, unknown> = {};
    try { saved = record(JSON.parse(this.#env.storage?.getItem(appearanceStorageKey) ?? "{}")); } catch { /* malformed or blocked storage */ }
    this.#preferences = preferences(saved.version === recordVersion ? saved : { ...saved, scheme: undefined });
    this.#custom = [];
    if (Array.isArray(saved.customThemes)) {
      for (const value of saved.customThemes) {
        const item = record(value);
        if (typeof item.id !== "string" || this.#find(item.id)) continue;
        try { this.#custom.push(readable(importTheme(JSON.stringify({ ...item, format: "dgn-theme" }), item.id))); }
        catch { /* a corrupt or unreadable theme cannot become active */ }
      }
    }
    if (!this.#find(this.#preferences.lightThemeID)) this.#preferences.lightThemeID = quietDesk.id;
    if (!this.#find(this.#preferences.darkThemeID)) this.#preferences.darkThemeID = quietDesk.id;
  }
  getSnapshot = (): AppearanceSnapshot => this.#snapshot;
  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  };
  dispose(): void {
    this.#env.dark?.removeEventListener("change", this.#mediaChanged);
    this.#env.reduced?.removeEventListener("change", this.#mediaChanged);
    this.#env.storageEvents?.removeEventListener("storage", this.#storageChanged);
    this.#listeners.clear();
  }
  #find(id: string): Theme | undefined { return builtIns.find(t => t.id === id) ?? this.#custom.find(t => t.id === id); }
  #require(id: string): Theme {
    const theme = this.#find(id);
    if (!theme) throw new ThemeFileError("This theme no longer exists.");
    return theme;
  }
  #build(): AppearanceSnapshot {
    const p = this.#preferences;
    const resolvedScheme = this.#schemeOverride ?? (p.scheme === "system" ? (this.#env.dark?.matches ? "dark" : "light") : p.scheme);
    const theme = this.#require(resolvedScheme === "light" ? p.lightThemeID : p.darkThemeID);
    return Object.freeze({
      ...p, themes: Object.freeze([...builtIns, ...this.#custom]), theme, themeID: theme.id,
      resolvedScheme,
      calmMotion: p.motion === "calm" || !!this.#env.reduced?.matches,
      persistenceError: this.#persistenceError,
    });
  }
  #apply(): void {
    const root = this.#env.root;
    if (!root) return;
    const s = this.#snapshot;
    root.dataset.scheme = s.resolvedScheme;
    root.dataset.theme = s.themeID;
    root.dataset.textSize = String(s.textSize);
    root.dataset.motion = s.calmMotion ? "calm" : "full";
    for (const [key, value] of Object.entries(themeStyle(s.theme[s.resolvedScheme]))) root.style.setProperty(key, value);
  }
  #publish(persist: boolean): void {
    if (persist) {
      try {
        if (!this.#env.storage) throw new Error("Storage unavailable");
        this.#env.storage.setItem(appearanceStorageKey, JSON.stringify({ version: recordVersion, ...this.#preferences, customThemes: this.#custom }));
        this.#persistenceError = undefined;
      } catch { this.#persistenceError = "Could not save appearance on this device. Changes apply until you reload."; }
    }
    this.#snapshot = this.#build();
    this.#apply();
    for (const listener of [...this.#listeners]) listener();
  }
  #mediaChanged = (): void => {
    const next = this.#build();
    if (next.resolvedScheme !== this.#snapshot.resolvedScheme || next.calmMotion !== this.#snapshot.calmMotion) this.#publish(false);
  };
  #storageChanged = (event: Event): void => {
    if ("key" in event && (event.key === appearanceStorageKey || event.key === null)) this.reload();
  };
  /** Re-read device preferences after external changes or removal; never writes them back. */
  reload = (): void => {
    this.#load();
    this.#persistenceError = undefined;
    const next = this.#build();
    if (JSON.stringify(next) !== JSON.stringify(this.#snapshot)) this.#publish(false);
  };
  /** Evidence routes may preview a scheme without overwriting the student's saved choice. */
  setSchemeOverride = (scheme: Scheme | undefined): void => {
    if (this.#schemeOverride === scheme) return;
    this.#schemeOverride = scheme;
    this.#mediaChanged();
  };
  update = (change: Partial<AppearancePreferences>): void => {
    const next = preferences({ ...this.#preferences, ...change });
    this.#require(next.lightThemeID);
    this.#require(next.darkThemeID);
    if (JSON.stringify(next) === JSON.stringify(this.#preferences) && !this.#persistenceError) return;
    this.#preferences = next;
    this.#publish(true);
  };
  checkTheme = (draft: Pick<Theme, "light" | "dark">): ContrastProblem[] => contrastProblems(draft);
  #id(): string {
    const id = (this.#env.makeID ?? (() => crypto.randomUUID()))();
    if (!id || this.#find(id)) throw new ThemeFileError("Could not create a unique theme.");
    return id;
  }
  #draft(draft: ThemeDraft, id: string): Theme {
    return readable(importTheme(exportTheme({ ...draft, id, custom: true }), id));
  }
  /** at: a place among the custom themes, as when Undo puts a deleted theme back. */
  #add(theme: Theme, at?: number): Theme {
    if (at === undefined) this.#custom.push(theme);
    else this.#custom.splice(Math.max(0, Math.min(at, this.#custom.length)), 0, theme);
    this.#publish(true);
    return theme;
  }
  createTheme = (draft: ThemeDraft): Theme => this.#add(this.#draft(draft, this.#id()));
  importTheme = (text: string, at?: number): Theme => this.#add(readable(importTheme(text, this.#id())), at);
  exportTheme = (id: string): string => exportTheme(this.#require(id));
  duplicateTheme = (id: string): Theme => {
    const source = this.#require(id);
    return this.createTheme({ ...source, name: copyName(source.name, this.getSnapshot().themes.map(theme => theme.name)) });
  };
  editTheme = (id: string, draft: ThemeDraft): Theme => {
    if (!this.#require(id).custom) throw new ThemeFileError("Duplicate a built-in theme before editing.");
    const theme = this.#draft(draft, id);
    this.#custom = this.#custom.map(t => t.id === id ? theme : t);
    this.#publish(true);
    return theme;
  };
  deleteTheme = (id: string): void => {
    if (!this.#require(id).custom) throw new ThemeFileError("Built-in themes cannot be deleted.");
    this.#custom = this.#custom.filter(t => t.id !== id);
    if (this.#preferences.lightThemeID === id) this.#preferences.lightThemeID = quietDesk.id;
    if (this.#preferences.darkThemeID === id) this.#preferences.darkThemeID = quietDesk.id;
    this.#publish(true);
  };
}

let singleton: AppearanceData | undefined;
export function appearanceData(): AppearanceData { return singleton ??= new AppearanceData(); }
/** Call before mounting the app. A query-string preview must never persist as a preference. */
export function initializeAppearance(schemeOverride?: Scheme): AppearanceData {
  const data = appearanceData();
  data.setSchemeOverride(schemeOverride);
  return data;
}
/** Called by durable device removal; refresh the live singleton as well as deleting saved preferences. */
export function clearAppearanceStorage(storage: RemovalStorage | undefined = browserStorage()): void {
  if (storage && storage.getItem(appearanceStorageKey) !== null) {
    if (!storage.removeItem) throw new Error("Could not remove device appearance settings.");
    storage.removeItem(appearanceStorageKey);
    if (storage.getItem(appearanceStorageKey) !== null) throw new Error("Could not remove device appearance settings.");
  }
  singleton?.reload();
}
export function useAppearance(): AppearanceSnapshot {
  const data = appearanceData();
  return useSyncExternalStore(data.subscribe, data.getSnapshot, data.getSnapshot);
}
export function useAppearanceActions(): AppearanceData { return appearanceData(); }
