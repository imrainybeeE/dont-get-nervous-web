import { expect, test, vi } from "vitest";
import { AppearanceData, ThemeContrastError, appearanceStorageKey, clearAppearanceStorage, initializeAppearance } from "../src/data/appearance.ts";
import { builtInThemes, quietDesk, lime, night, ThemeFileError, themeStyle } from "../src/theme/themes.ts";

function fixture() {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); } };
  function media() {
    const listeners = new Set<EventListenerOrEventListenerObject>();
    const m = {
      matches: false,
      addEventListener: (_: string, listener: EventListenerOrEventListenerObject) => { listeners.add(listener); },
      removeEventListener: (_: string, listener: EventListenerOrEventListenerObject) => { listeners.delete(listener); },
      change(matches: boolean) {
        m.matches = matches;
        for (const l of listeners) if (typeof l === "function") l(new Event("change"));
      },
      listeners,
    };
    return m;
  }
  const dark = media(), reduced = media();
  const dataset: DOMStringMap = {};
  const style = { setProperty: vi.fn() } as unknown as CSSStyleDeclaration;
  let counter = 0;
  const storageEvents = new EventTarget();
  const env = { storage, dark: dark as unknown as MediaQueryList, reduced: reduced as unknown as MediaQueryList,
    root: { dataset, style }, makeID: () => "custom-" + ++counter, storageEvents };
  const storageChanged = () => storageEvents.dispatchEvent(Object.assign(new Event("storage"), { key: appearanceStorageKey }));
  return { values, env, dataset, style, dark, reduced, storageChanged };
}

test("legacy themeID migrates to both selections, including saved custom themes", () => {
  const f = fixture();
  const custom = { ...quietDesk, id: "old-custom", name: "Old desk", custom: true };
  f.values.set(appearanceStorageKey, JSON.stringify({ themeID: custom.id, customThemes: [custom] }));
  const store = new AppearanceData(f.env);
  expect(store.getSnapshot()).toMatchObject({ lightThemeID: custom.id, darkThemeID: custom.id, theme: custom });
  store.update({ textSize: 4 });
  const saved = JSON.parse(f.values.get(appearanceStorageKey) ?? "{}");
  expect(saved).toMatchObject({ lightThemeID: custom.id, darkThemeID: custom.id });
  expect(saved).not.toHaveProperty("themeID");
  store.dispose();
});

test("missing theme ids fall back independently and new fields take precedence over legacy data", () => {
  const f = fixture();
  f.values.set(appearanceStorageKey, JSON.stringify({ themeID: night.id, lightThemeID: lime.id, darkThemeID: "deleted" }));
  const store = new AppearanceData(f.env);
  expect(store.getSnapshot()).toMatchObject({ lightThemeID: lime.id, darkThemeID: quietDesk.id });
  f.values.set(appearanceStorageKey, JSON.stringify({ themeID: "deleted" }));
  f.storageChanged();
  expect(store.getSnapshot()).toMatchObject({ lightThemeID: quietDesk.id, darkThemeID: quietDesk.id });
  store.dispose();
});

test("separate themes apply their own palettes immediately on system and explicit scheme changes", () => {
  const f = fixture();
  const store = new AppearanceData(f.env);
  expect(store.getSnapshot()).toMatchObject({ lightThemeID: quietDesk.id, darkThemeID: quietDesk.id });
  const listener = vi.fn();
  store.subscribe(listener);
  store.update({ scheme: "system", lightThemeID: lime.id, darkThemeID: night.id });
  const saved = f.values.get(appearanceStorageKey);
  const assertActive = (theme: typeof quietDesk, scheme: "light" | "dark") => {
    expect(store.getSnapshot()).toMatchObject({ lightThemeID: lime.id, darkThemeID: night.id,
      resolvedScheme: scheme, themeID: theme.id, theme: { id: theme.id, name: theme.name } });
    expect(f.dataset).toMatchObject({ scheme, theme: theme.id });
    for (const [key, value] of Object.entries(themeStyle(theme[scheme]))) {
      expect(f.style.setProperty).toHaveBeenCalledWith(key, value);
    }
  };
  assertActive(lime, "light");
  vi.mocked(f.style.setProperty).mockClear();
  f.dark.change(true);
  assertActive(night, "dark");
  expect(listener).toHaveBeenCalledTimes(2);
  expect(f.values.get(appearanceStorageKey)).toBe(saved);
  vi.mocked(f.style.setProperty).mockClear();
  f.dark.change(false);
  assertActive(lime, "light");
  store.update({ scheme: "dark" });
  assertActive(night, "dark");
  store.setSchemeOverride("light");
  assertActive(lime, "light");
  store.setSchemeOverride(undefined);
  assertActive(night, "dark");
  store.dispose();
  const reloaded = new AppearanceData(f.env);
  expect(reloaded.getSnapshot()).toMatchObject({ lightThemeID: lime.id, darkThemeID: night.id, theme: night });
  reloaded.dispose();
});

test("each selection accepts built-ins or saved custom themes and rejects unknown ids atomically", () => {
  const f = fixture();
  const store = new AppearanceData(f.env);
  const custom = store.duplicateTheme(quietDesk.id);
  store.update({ lightThemeID: lime.id });
  expect(store.getSnapshot()).toMatchObject({ lightThemeID: lime.id, darkThemeID: quietDesk.id });
  store.update({ darkThemeID: custom.id });
  expect(store.getSnapshot()).toMatchObject({ lightThemeID: lime.id, darkThemeID: custom.id });
  const before = store.getSnapshot();
  const saved = f.values.get(appearanceStorageKey);
  expect(() => store.update({ lightThemeID: "unknown", darkThemeID: night.id })).toThrow(ThemeFileError);
  expect(() => store.update({ lightThemeID: custom.id, darkThemeID: "unknown" })).toThrow(ThemeFileError);
  expect(store.getSnapshot()).toBe(before);
  expect(f.values.get(appearanceStorageKey)).toBe(saved);
  store.update({ lightThemeID: custom.id, darkThemeID: night.id });
  expect(store.getSnapshot()).toMatchObject({ lightThemeID: custom.id, darkThemeID: night.id });
  store.dispose();
});

test("deleting a custom theme resets only the selections that refer to it", () => {
  const f = fixture();
  const store = new AppearanceData(f.env);
  const light = store.duplicateTheme(quietDesk.id);
  const dark = store.duplicateTheme(quietDesk.id);
  store.update({ lightThemeID: light.id, darkThemeID: dark.id });
  store.deleteTheme(light.id);
  expect(store.getSnapshot()).toMatchObject({ lightThemeID: quietDesk.id, darkThemeID: dark.id, theme: quietDesk });
  store.update({ lightThemeID: lime.id, scheme: "dark" });
  store.deleteTheme(dark.id);
  expect(store.getSnapshot()).toMatchObject({ lightThemeID: lime.id, darkThemeID: quietDesk.id, theme: quietDesk });
  const both = store.duplicateTheme(quietDesk.id);
  store.update({ lightThemeID: both.id, darkThemeID: both.id });
  store.deleteTheme(both.id);
  expect(store.getSnapshot()).toMatchObject({ lightThemeID: quietDesk.id, darkThemeID: quietDesk.id });
  expect(JSON.parse(f.values.get(appearanceStorageKey) ?? "{}")).toMatchObject({ lightThemeID: quietDesk.id, darkThemeID: quietDesk.id });
  store.dispose();
});

test("all appearance preferences and custom themes survive a reload and apply live", () => {
  const f = fixture();
  const first = new AppearanceData(f.env);
  expect(first.getSnapshot()).toMatchObject({ scheme: "light", sounds: false, screenShake: true, particles: true, blackoutHints: false });
  const changed = vi.fn();
  const unsubscribe = first.subscribe(changed);
  const custom = first.createTheme({ ...quietDesk, name: "My desk", dark: { ...quietDesk.dark, accent: "#9effc4" } });
  first.update({ scheme: "dark", lightThemeID: custom.id, darkThemeID: custom.id, textSize: 5, motion: "calm", screenShake: false,
    particles: false, sounds: true, blackoutHints: true, sidebarOpen: false, coachOpen: false });
  expect(f.dataset).toMatchObject({ scheme: "dark", theme: custom.id, textSize: "5", motion: "calm" });
  expect(f.style.setProperty).toHaveBeenCalledWith("--accent", custom.dark.accent);
  expect(changed).toHaveBeenCalledTimes(2);
  unsubscribe();
  first.dispose();
  const second = new AppearanceData(f.env);
  expect(second.getSnapshot()).toEqual(first.getSnapshot());
  expect(second.getSnapshot().theme).toEqual(custom);
  expect(f.style.setProperty).toHaveBeenLastCalledWith("--cue", custom.dark.cue);
  expect(f.dataset).toMatchObject({ scheme: "dark", theme: custom.id, textSize: "5", motion: "calm" });
  expect(second.getSnapshot()).toBe(second.getSnapshot());
  second.dispose();
});

test("system scheme and reduced motion follow media changes, with replay-safe subscriptions", () => {
  const f = fixture();
  const store = new AppearanceData(f.env);
  store.update({ scheme: "system" });
  const listener = vi.fn();
  store.subscribe(listener)();
  const cleanup = store.subscribe(listener);
  f.dark.change(true);
  f.reduced.change(true);
  expect(store.getSnapshot()).toMatchObject({ resolvedScheme: "dark", calmMotion: true, motion: "full" });
  expect(f.dataset).toMatchObject({ scheme: "dark", motion: "calm" });
  expect(listener).toHaveBeenCalledTimes(2);
  store.update({ scheme: "light", motion: "calm" });
  f.dark.change(false);
  f.reduced.change(false);
  expect(store.getSnapshot()).toMatchObject({ resolvedScheme: "light", calmMotion: true });
  store.update({ motion: "full" });
  expect(store.getSnapshot().calmMotion).toBe(false);
  cleanup();
  store.dispose();
  expect(f.dark.listeners.size).toBe(0);
  expect(f.reduced.listeners.size).toBe(0);
});

test("theme import, duplicate, edit, export and deletion preserve readable palettes", () => {
  const f = fixture();
  const store = new AppearanceData(f.env);
  const custom = store.duplicateTheme(quietDesk.id);
  const edited = store.editTheme(custom.id, { ...custom, name: "New name" });
  const file = store.exportTheme(edited.id);
  expect(JSON.parse(file)).toMatchObject({ format: "dgn-theme", name: "New name" });
  const imported = store.importTheme(file);
  expect(imported.id).not.toBe(custom.id);
  expect(imported.dark).toEqual(edited.dark);
  store.update({ lightThemeID: imported.id, darkThemeID: imported.id });
  store.deleteTheme(imported.id);
  expect(store.getSnapshot().themeID).toBe(quietDesk.id);
  expect(() => store.deleteTheme(quietDesk.id)).toThrow();
  const invalid = { ...quietDesk, light: { ...quietDesk.light, ink: quietDesk.light.slab } };
  expect(store.checkTheme(invalid)).toContainEqual(expect.objectContaining({ scheme: "light", what: "Text on Page", ratio: 1 }));
  const before = store.getSnapshot();
  expect(() => store.createTheme(invalid)).toThrow(ThemeContrastError);
  expect(() => store.editTheme(custom.id, invalid)).toThrow(/Text on Page/);
  expect(() => store.importTheme(JSON.stringify({ ...invalid, format: "dgn-theme" }))).toThrow(/Text on Page/);
  expect(store.getSnapshot()).toBe(before);
  store.dispose();
});

test("malformed preferences and legacy reduced motion load safely", () => {
  const f = fixture();
  f.values.set(appearanceStorageKey, JSON.stringify({ scheme: "wrong", textSize: 99, themeID: "missing", calmMotion: true, customThemes: [null] }));
  const store = new AppearanceData(f.env);
  expect(store.getSnapshot()).toMatchObject({ scheme: "light", textSize: 3, themeID: quietDesk.id, motion: "calm" });
  store.dispose();
});

test("scheme previews never overwrite saved preferences, and external changes or removal apply live", () => {
  const f = fixture();
  const store = new AppearanceData(f.env);
  const custom = store.duplicateTheme(quietDesk.id);
  store.update({ lightThemeID: custom.id, darkThemeID: custom.id, scheme: "dark", textSize: 5 });
  const saved = f.values.get(appearanceStorageKey);
  store.setSchemeOverride("light");
  expect(store.getSnapshot()).toMatchObject({ scheme: "dark", resolvedScheme: "light" });
  expect(f.dataset.scheme).toBe("light");
  expect(f.values.get(appearanceStorageKey)).toBe(saved);
  store.setSchemeOverride(undefined);
  expect(f.dataset.scheme).toBe("dark");
  f.values.set("unrelated", "keep");
  expect(() => clearAppearanceStorage({ getItem: f.env.storage.getItem })).toThrow();
  clearAppearanceStorage(f.env.storage);
  f.storageChanged();
  expect(store.getSnapshot()).toMatchObject({ themeID: quietDesk.id, textSize: 3, scheme: "light" });
  expect(store.getSnapshot().themes).toHaveLength(builtInThemes.length);
  expect(f.dataset).toMatchObject({ scheme: "light", textSize: "3", theme: quietDesk.id });
  expect(f.values.has(appearanceStorageKey)).toBe(false);
  expect(f.values.get("unrelated")).toBe("keep");
  store.dispose();
});

test("a failed localStorage write is visible and can be retried without losing the live appearance", () => {
  const f = fixture();
  const save = f.env.storage.setItem;
  f.env.storage.setItem = () => { throw new Error("Storage blocked"); };
  const store = new AppearanceData(f.env);
  store.update({ scheme: "dark" });
  expect(store.getSnapshot().persistenceError).toMatch(/Could not save appearance/);
  expect(f.dataset.scheme).toBe("dark");
  expect(f.values.has(appearanceStorageKey)).toBe(false);
  f.env.storage.setItem = save;
  store.update({ scheme: "dark" });
  expect(store.getSnapshot().persistenceError).toBeUndefined();
  expect(JSON.parse(f.values.get(appearanceStorageKey) ?? "{}").scheme).toBe("dark");
  store.dispose();
});

test("startup initialization applies persisted custom colours before subscription and same-tab removal resets the singleton", () => {
  const f = fixture();
  const seed = new AppearanceData(f.env);
  const custom = seed.createTheme({ ...quietDesk, name: "Personal desk", dark: { ...quietDesk.dark, accent: "#9effc4" } });
  seed.update({ lightThemeID: custom.id, darkThemeID: custom.id, scheme: "dark", textSize: 5, motion: "calm", sidebarOpen: false, coachOpen: false });
  seed.dispose();
  vi.stubGlobal("localStorage", f.env.storage);
  vi.stubGlobal("document", { documentElement: f.env.root });
  vi.stubGlobal("matchMedia", (query: string) => query.includes("color-scheme") ? f.env.dark : f.env.reduced);
  vi.stubGlobal("window", f.env.storageEvents);
  const store = initializeAppearance();
  try {
    expect(f.dataset).toMatchObject({ scheme: "dark", textSize: "5", motion: "calm", theme: custom.id });
    expect(f.style.setProperty).toHaveBeenCalledWith("--accent", custom.dark.accent);
    expect(store.getSnapshot()).toMatchObject({ sidebarOpen: false, coachOpen: false });
    expect(initializeAppearance("light")).toBe(store);
    expect(f.dataset.scheme).toBe("light");
    expect(initializeAppearance()).toBe(store);
    expect(f.dataset.scheme).toBe("dark");
    clearAppearanceStorage();
    expect(store.getSnapshot()).toMatchObject({ themeID: quietDesk.id, scheme: "light", textSize: 3 });
    expect(store.getSnapshot().themes).toHaveLength(builtInThemes.length);
    expect(f.dataset).toMatchObject({ scheme: "light", textSize: "3", theme: quietDesk.id, motion: "full" });
  } finally {
    store.dispose();
    vi.unstubAllGlobals();
  }
});

test("a new device starts light; a scheme saved before it was a choice is dropped, and a chosen one is kept", () => {
  const f = fixture();
  f.dark.change(true);
  const fresh = new AppearanceData(f.env);
  expect(fresh.getSnapshot()).toMatchObject({ scheme: "light", resolvedScheme: "light" });
  fresh.dispose();
  f.values.set(appearanceStorageKey, JSON.stringify({ scheme: "system", textSize: 4, sidebarOpen: false }));
  const old = new AppearanceData(f.env);
  expect(old.getSnapshot()).toMatchObject({ scheme: "light", textSize: 4, sidebarOpen: false });
  old.update({ scheme: "system" });
  old.dispose();
  const chosen = new AppearanceData(f.env);
  expect(chosen.getSnapshot()).toMatchObject({ scheme: "system", resolvedScheme: "dark" });
  chosen.dispose();
});
