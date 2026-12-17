import { expect, test, vi } from "vitest";
import { AppearanceData, copyName } from "../src/data/appearance.ts";
import { quietDesk, lime, night } from "../src/theme/themes.ts";
import { deleteWithUndo, themeError } from "../src/settings/actions.ts";
import { modeThemes, selectTheme } from "../src/settings/modeThemes.ts";
import { keyProblem, modelChoice, modelChoices, modelFallbackText, providerOrder, providerStatus } from "../src/settings/ai.ts";
import { OpenRouterProvider } from "../../src/CoachAgent/index.ts";
import { isSettingsHash, sectionFromHash, sections } from "../src/settings/navigation.ts";
import { accentValue, retentionDays, retentionOptions, retentionValue } from "../src/settings/scriptDefaults.ts";
import { backupFileName, isSafari, persistenceText, restoreFailureText, restoredText, syncText } from "../src/settings/accountText.ts";

function fixture() {
  const values = new Map<string, string>();
  let id = 0;
  const env = { storage: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } },
    makeID: () => "theme-" + ++id };
  return { data: new AppearanceData(env), env };
}

function modeFixture() {
  const { data } = fixture();
  const update = vi.spyOn(data, "update");
  return { data, store: data, update };
}
const ids = (data: AppearanceData) => { const { lightThemeID, darkThemeID } = data.getSnapshot(); return { lightThemeID, darkThemeID }; };

test("each orb changes only its mode; the card selects both and previews resolve independently", () => {
  const { store, update } = modeFixture();
  selectTheme(store, lime.id, "light");
  expect(update).toHaveBeenLastCalledWith({ lightThemeID: lime.id });
  selectTheme(store, night.id, "dark");
  expect(update).toHaveBeenLastCalledWith({ darkThemeID: night.id });
  expect(modeThemes(store.getSnapshot())).toEqual({ light: lime, dark: night });
  selectTheme(store, quietDesk.id);
  expect(update).toHaveBeenLastCalledWith({ lightThemeID: quietDesk.id, darkThemeID: quietDesk.id });
  expect(modeThemes(store.getSnapshot())).toEqual({ light: quietDesk, dark: quietDesk });
});

test("Undo restores a theme's exported palette and both selections", () => {
  const { data, store } = modeFixture();
  const custom = data.duplicateTheme(quietDesk.id);
  const edited = data.editTheme(custom.id, { ...custom, name: "Speech desk" });
  selectTheme(store, edited.id);
  const undo = deleteWithUndo(store, edited);
  expect(data.getSnapshot().themes.some(t => t.id === edited.id)).toBe(false);
  expect(ids(store)).toEqual({ lightThemeID: quietDesk.id, darkThemeID: quietDesk.id });
  const restored = undo();
  expect(restored.id).not.toBe(edited.id);
  expect(data.exportTheme(restored.id)).toBe(JSON.stringify({ format: "dgn-theme", version: 3, name: edited.name, light: edited.light, dark: edited.dark }, null, 2));
  expect(ids(store)).toEqual({ lightThemeID: restored.id, darkThemeID: restored.id });
});

test.each(["light", "dark"] as const)("Undo restores only the deleted %s selection", scheme => {
  const { data, store, update } = modeFixture();
  const custom = data.duplicateTheme(quietDesk.id);
  selectTheme(store, night.id);
  selectTheme(store, custom.id, scheme);
  const undo = deleteWithUndo(store, custom);
  const restored = undo();
  expect(update).toHaveBeenLastCalledWith(scheme === "light" ? { lightThemeID: restored.id } : { darkThemeID: restored.id });
  expect(modeThemes(store.getSnapshot())).toEqual(scheme === "light" ? { light: restored, dark: night } : { light: night, dark: restored });
});

test("Undo of an inactive theme leaves both selected themes unchanged", () => {
  const { data, store } = modeFixture();
  const custom = data.duplicateTheme(quietDesk.id);
  const undo = deleteWithUndo(store, custom);
  const other = data.duplicateTheme(quietDesk.id);
  selectTheme(store, other.id);
  undo();
  expect(ids(store)).toEqual({ lightThemeID: other.id, darkThemeID: other.id });
});

test("Malformed and unreadable imports produce plain-language errors and leave preferences unchanged", () => {
  const { data } = fixture();
  const before = data.getSnapshot();
  for (const input of ["not JSON", JSON.stringify({ format: "dgn-theme" })]) {
    try { data.importTheme(input); throw new Error("accepted bad file"); }
    catch (error) { expect(themeError(error)).toBe("That file isn't a theme. Choose one saved with Export in a theme's editor."); }
    expect(data.getSnapshot()).toBe(before);
  }
  const bad = JSON.parse(data.exportTheme(quietDesk.id));
  bad.light.ink = bad.light.slab;
  try { data.importTheme(JSON.stringify(bad)); throw new Error("accepted unreadable palette"); }
  catch (error) { expect(themeError(error)).toContain("Light: Text on Page is 1.0:1, needs 4.5:1"); }
  expect(data.getSnapshot()).toBe(before);
});

test("every AI service is listed, in the synced order first", () => {
  expect(providerOrder(["claude"])).toEqual(["claude", "openRouter", "gemini"]);
  expect(providerOrder(["gemini", "openRouter", "claude"])).toEqual(["gemini", "openRouter", "claude"]);
});

test("a service's status says what the student must do next", () => {
  expect(providerStatus(false, true)).toBe("Off on this device.");
  expect(providerStatus(false, false)).toBe("Off on this device. Add a key to switch it on.");
  expect(providerStatus(true, false, true)).toBe("Ready. It's free, and no key is needed.");
  expect(providerStatus(false, false, true)).toBe("Off on this device. Switch it on to use it free, with no key.");
  expect(providerStatus(true, true, true)).toBe(providerStatus(true, true));
  expect(providerStatus(true, false)).toBe("Add a key to use it.");
  expect(providerStatus(true, true)).toBe("Saved. It's tried the first time the coach or judge needs it.");
});

test("a pasted key is checked by its shape alone and says what is wrong in words", () => {
  expect(keyProblem("openRouter", "sk-or-v1-" + "a".repeat(64))).toBeUndefined();
  expect(keyProblem("claude", "sk-ant-api03-" + "b".repeat(80))).toBeUndefined();
  expect(keyProblem("gemini", "AIza" + "c".repeat(35))).toBeUndefined();
  expect(keyProblem("openRouter", "hello this is not a key")).toBe("That doesn't look like a key for OpenRouter. OpenRouter keys start with sk-or-");
  expect(keyProblem("gemini", "nonsense")).toBe("That doesn't look like a key for Gemini. Gemini keys start with AIza");
  expect(keyProblem("openRouter", "sk-ant-api03-" + "b".repeat(80))).toBe("That key is for Claude. Paste it under Claude, or paste your OpenRouter key here.");
  expect(keyProblem("claude", "sk-ant-abc")).toBe("That key is too short. Copy the whole key.");
  expect(keyProblem("claude", "sk-ant-api03 " + "b".repeat(40))).toBe("A key has no spaces. Copy it again from the page where you made it.");
});

test("settings hashes name a section, and anything else falls back", () => {
  expect(sectionFromHash("#/settings/ai")).toBe("ai");
  expect(sectionFromHash("#/settings/appearance")).toBe("appearance");
  expect(sectionFromHash("#/settings")).toBeUndefined();
  expect(sectionFromHash("#/settings/nope")).toBeUndefined();
  expect(isSettingsHash("#/settings/ai") && isSettingsHash("#/settings") && !isSettingsHash("#/settingsx")).toBe(true);
});

test("a copy of the app without Drive sync names its data section for what it holds", () => {
  expect(import.meta.env.VITE_GOOGLE_CLIENT_ID).toBeFalsy();
  expect(sections.find(section => section.id === "account")?.label).toBe("Your data");
});

test("accents fall back to each language's default recognition locale", () => {
  expect(accentValue({}, "en")).toBe("en-SG");
  expect(accentValue({ en: "en-GB" }, "en")).toBe("en-GB");
  expect(accentValue({}, "zh")).toBe("zh-CN");
});

test("recording retention keeps an unusual stored value selectable", () => {
  expect(retentionValue(undefined)).toBe("never");
  expect(retentionDays("never")).toBeUndefined();
  expect(retentionDays("30")).toBe(30);
  expect(retentionOptions(30).map(option => option.value)).toEqual(["7", "30", "never"]);
  expect(retentionOptions(14).at(-1)).toEqual({ value: "14", label: "After 14 days" });
  expect(retentionOptions(0).at(-1)).toEqual({ value: "0", label: "At the next sync" });
});

test("account lines say what happened in words", () => {
  expect(syncText({ syncEnabled: false, sync: { kind: "idle" } })).toBe("Sync is off.");
  expect(syncText({ syncEnabled: true, sync: { kind: "complete", report: { pushed: 2, pulled: 0, conflicts: 1, errors: 0 } } }))
    .toBe("Synced: 2 sent, 1 edit replaced by a newer one.");
  expect(syncText({ syncEnabled: true, sync: { kind: "complete", report: { pushed: 0, pulled: 0, conflicts: 0, errors: 0 } } })).toBe("Up to date.");
  const atRisk = { status: "atRisk", persisted: false, usage: undefined, quota: undefined } as const;
  expect(persistenceText({ ...atRisk, status: "unknown", persisted: undefined }, { safari: false, sync: true })).toBeUndefined();
  expect(persistenceText(atRisk, { safari: true, sync: true })).toBe("Safari can clear the app's data if you don't open it for a while. Add the app to your Home Screen, or sign in to sync, to keep it safe.");
  expect(persistenceText(atRisk, { safari: true, sync: false })).toBe("Safari can clear the app's data if you don't open it for a while. Add the app to your Home Screen to keep it safe.");
  expect(persistenceText(atRisk, { safari: false, sync: false })).toBe("Your browser can clear the app's data when the device runs low on space. To keep it safe, choose Keep my data on this device.");
  expect(persistenceText(atRisk, { safari: false, sync: true })).not.toMatch(/Safari/);
  expect(restoredText({ inserted: 1, updated: 0, kept: 4, recordingsRestored: 0, draftsRestored: 0 })).toBe("Restored 1 item from the backup.");
  expect(backupFileName(new Date("2026-12-10T10:00:00Z"))).toBe("dgn-backup-2026-12-10.json");
});

test("only Safari itself is called Safari", () => {
  const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";
  expect(isSafari(mac + " Version/18.0 Safari/605.1.15")).toBe(true);
  expect(isSafari("Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1")).toBe(true);
  expect(isSafari(mac + " Chrome/131.0.0.0 Safari/537.36")).toBe(false);
  expect(isSafari("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1")).toBe(false);
  expect(isSafari("Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")).toBe(false);
});

test("Undo puts a deleted theme back in its place among the custom themes", () => {
  const { data, store } = modeFixture();
  const names = () => data.getSnapshot().themes.filter(t => t.custom).map(t => t.name);
  const [first, second, third] = ["One", "Two", "Three"].map(name => data.editTheme(data.duplicateTheme(quietDesk.id).id, { ...quietDesk, name }));
  const before = names();
  const undo = deleteWithUndo(store, second!);
  expect(names()).not.toContain("Two");
  undo();
  expect(names()).toEqual(before);
  void first; void third;
});

test("a file that isn't a backup is called that; a damaged backup keeps its own message", () => {
  const notBackup = "This isn't a don't get nervous! backup file. Choose one made with Download a backup.";
  const damaged = new Error("This backup contains invalid or damaged data. No work was imported.");
  expect(restoreFailureText("<!doctype html><html><head>", damaged)).toBe(notBackup);
  expect(restoreFailureText('{"name":"my theme","light":{}}', new Error("This is not a don't get nervous! backup file."))).toBe(notBackup);
  expect(restoreFailureText("", damaged)).toBe(notBackup);
  expect(restoreFailureText('{"format":"dontgetnervous-backup","version":1,"records":[{"id', damaged)).toBe(damaged.message);
  expect(restoreFailureText('{\n  "format": "dontgetnervous-backup",\n  "version": 2', new Error("This backup version is not supported.")))
    .toBe("This backup version is not supported.");
});

test("the OpenRouter model is chosen by name among the free models the app knows, or typed under Other", () => {
  const ids = modelChoices.map(choice => choice.value);
  expect(ids).toEqual([OpenRouterProvider.recommended, ...OpenRouterProvider.backups, "other"]);
  expect(modelChoices.every(choice => !choice.label.includes("/"))).toBe(true);
  expect(modelChoice(OpenRouterProvider.recommended)).toBe(OpenRouterProvider.recommended);
  expect(modelChoice(OpenRouterProvider.freeRouter)).toBe(OpenRouterProvider.freeRouter);
  expect(modelChoice("meta-llama/llama-4:free")).toBe("other");
  expect(modelFallbackText(OpenRouterProvider.recommended)).toBe("When it's busy, OpenRouter tries Nemotron 3 Ultra, then any free model.");
  expect(modelFallbackText(OpenRouterProvider.freeRouter)).toBe("When it's busy, OpenRouter tries Nemotron 3 Ultra.");
  expect(modelFallbackText("meta-llama/llama-4:free")).toBe("When it's busy, OpenRouter tries Nemotron 3 Ultra, then any free model.");
});

test("theme copies are named as speech copies are, counting from the original's name", () => {
  expect(copyName("Night", ["Night"])).toBe("Night (copy)");
  expect(copyName("Night (copy)", ["Night", "Night (copy)"])).toBe("Night (copy 2)");
  expect(copyName("Night (copy 2)", ["Night", "Night (copy)", "Night (copy 2)"])).toBe("Night (copy 3)");
  expect(copyName("Sunset over Taman Tasik Titiwangsa Lake!", []).length).toBeLessThanOrEqual(40);
  expect(copyName("A very long theme name for the green", []), "cut at a word, never mid-word").toBe("A very long theme name (copy)");
});
