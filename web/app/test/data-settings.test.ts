import "../src/backend/services.ts";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, expect, test, vi } from "vitest";
import { AppSettings, Backup } from "../../src/Storage/index.ts";
import { ProviderRouter } from "../../src/CoachAgent/index.ts";
import { collect, FakeProvider, NoTools, user } from "../../test/CoachAgent/TestSupport.ts";
import { Backend } from "../src/backend/Backend.ts";
import { SettingsData, allowedProvidersStorageKey, clearAllowedProviders, readAllowedProviders, settingsData } from "../src/data/settings.ts";
import { appearanceStorageKey } from "../src/data/appearance.ts";

const opened: Backend[] = [];
const stores: SettingsData[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.dispose();
  for (const b of opened.splice(0)) b.close();
  vi.unstubAllGlobals();
});
function memoryStorage() {
  const map = new Map<string, string>();
  return { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => { map.set(key, value); },
    removeItem: (key: string) => { map.delete(key); } };
}
async function open(indexedDB: IDBFactory, storage: ReturnType<typeof memoryStorage>,
  fetch: typeof globalThis.fetch = async () => { throw new Error("Network is forbidden in this test"); }) {
  const backend = await Backend.open({ indexedDB, fetch, documentStorage: storage });
  opened.push(backend);
  const data = new SettingsData(backend, { storage });
  stores.push(data);
  return { backend, data };
}
test("every synced setting round-trips and changes are published through the facade", async () => {
  const db = new IDBFactory(), storage = memoryStorage();
  const { backend, data } = await open(db, storage);
  const listener = vi.fn();
  data.subscribe(listener)();
  const cleanup = data.subscribe(listener);
  await data.setFade({ cleanRoundsToInitial: 3, cleanRoundsToHidden: 4, keepSentenceStarts: true });
  await data.setHints({ enabled: false, initialDelay: 2, fullDelay: 5, sentenceEndMultiplier: 2 });
  await data.setLanguage("zh");
  await data.setAccent("en", "en-SG");
  await data.setAccent("ms", "ms-MY");
  await data.setAccent("zh", "zh-TW");
  await data.setStrictness("meaning");
  await data.setProviderOrder(["gemini", "claude", "openRouter", "gemini"]);
  await data.setOpenRouterModel("openrouter/free");
  await data.setOpenRouterModel("vendor/example");
  await data.setJudgeDifficulty("tough");
  await data.setKeepAudio(false);
  await data.setClearDeletedAfterDays(undefined);
  data.setAllowedProviders(["gemini", "claude"]);
  const snapshot = data.getSnapshot();
  expect(snapshot).toMatchObject({
    newScripts: { language: "zh", accents: { en: "en-SG", ms: "ms-MY", zh: "zh-TW" }, strictness: "meaning",
      fade: { cleanRoundsToInitial: 3, cleanRoundsToHidden: 4, keepSentenceStarts: true },
      hints: { enabled: false, initialDelay: 2, fullDelay: 5, sentenceEndMultiplier: 2 } },
    ai: { providers: ["gemini", "claude", "openRouter"], openRouterModel: "vendor/example", judgeDifficulty: "tough" },
    recordings: { keepAudio: false, clearDeletedAfterDays: undefined }, allowedProviders: ["gemini", "claude"],
  });
  expect(listener).toHaveBeenCalled();
  cleanup();
  const { data: reloaded } = await open(db, storage);
  expect(reloaded.getSnapshot()).toEqual(snapshot);
  expect(reloaded.getSnapshot()).toBe(reloaded.getSnapshot());
  await reloaded.setClearDeletedAfterDays(0);
  expect(reloaded.getSnapshot().recordings.clearDeletedAfterDays).toBe(0);
  await reloaded.setAccent("zh", undefined);
  expect(reloaded.getSnapshot().newScripts.accents.zh).toBeUndefined();
  await backend.settings.update(s => { s.ai.judgeDifficulty = "gentle"; });
  expect(data.getSnapshot().ai.judgeDifficulty).toBe("gentle");
});

test("keys exist only in device secrets, never in snapshots, sync fields or backup", async () => {
  const db = new IDBFactory(), storage = memoryStorage();
  const { data, backend } = await open(db, storage);
  const fake = "SYNTHETIC-KEY-123456";
  await data.setKey("openRouter", fake);
  await data.setKey("claude", "SYNTHETIC-CLAUDE-KEY");
  await data.setKey("gemini", "SYNTHETIC-GEMINI-KEY");
  data.setAllowedProviders(["openRouter", "gemini"]);
  expect(data.getSnapshot().hasKey).toEqual({ openRouter: true, claude: true, gemini: true });
  expect(await backend.secrets.readSecret("openRouter")).toBe(fake);
  expect(JSON.stringify(data.getSnapshot())).not.toContain("SYNTHETIC-");
  const synced = await backend.settings.settings();
  expect(JSON.stringify([...AppSettings.fields(synced)])).not.toContain("SYNTHETIC-");
  expect(JSON.stringify([...AppSettings.fields(synced)])).not.toContain("allowedProviders");
  const backup = await (await new Backup(backend.database).export()).text();
  expect(backup).not.toContain("SYNTHETIC-");
  expect(backup).not.toContain("allowedProviders");
  expect(storage.getItem(allowedProvidersStorageKey)).toBe('["openRouter","gemini"]');
  const { data: reloaded } = await open(db, storage);
  expect(reloaded.getSnapshot().hasKey).toEqual({ openRouter: true, claude: true, gemini: true });
  await reloaded.setKey("openRouter", undefined);
  expect(reloaded.getSnapshot().hasKey.openRouter).toBe(false);
  expect(await backend.secrets.readSecret("openRouter")).toBeUndefined();
  await data.refresh();
  expect(data.getSnapshot().hasKey.openRouter).toBe(false);
});

test("device consent is independent of synced order and drives the router's live callback", async () => {
  const db = new IDBFactory(), storage = memoryStorage();
  const { data } = await open(db, storage);
  const first = new FakeProvider("openRouter"), second = new FakeProvider("claude");
  const router = new ProviderRouter([first, second], undefined, { allowedProviders: () => readAllowedProviders(storage) });
  const run = () => collect(router.respond("system", [user("hello")], [], NoTools));
  expect((await run()).error).toMatchObject({ reason: { kind: "noneEnabled" } });
  expect(first.calls).toBe(0);
  data.setAllowedProviders(["claude"]);
  expect((await run()).error).toBeUndefined();
  expect(first.calls).toBe(0);
  expect(second.calls).toBe(1);
  data.setAllowedProviders(["openRouter"]);
  expect((await run()).error).toBeUndefined();
  expect(first.calls).toBe(1);
  expect(second.calls).toBe(1);
  const { data: other } = await open(db, memoryStorage());
  expect(other.getSnapshot().allowedProviders).toEqual([]);
  expect(other.getSnapshot().ai.providers).toEqual(data.getSnapshot().ai.providers);
  storage.setItem(allowedProvidersStorageKey, "invalid");
  expect((await run()).error).toMatchObject({ reason: { kind: "noneEnabled" } });
});

test("controller identity is stable and invalid settings do not change stored values", async () => {
  const { backend, data } = await open(new IDBFactory(), memoryStorage());
  const controller = settingsData(backend);
  stores.push(controller);
  expect(settingsData(backend)).toBe(controller);
  const before = data.getSnapshot();
  await expect(data.setClearDeletedAfterDays(-1)).rejects.toThrow();
  await expect(data.setFade({ cleanRoundsToHidden: -1 })).rejects.toThrow();
  await expect(data.setHints({ initialDelay: Infinity })).rejects.toThrow();
  expect(data.getSnapshot()).toBe(before);
});

test("device consent cleanup is idempotent, isolated and fails if persisted permissions cannot be erased", () => {
  const storage = memoryStorage();
  storage.setItem(allowedProvidersStorageKey, '["claude"]');
  storage.setItem("unrelated", "keep");
  vi.stubGlobal("localStorage", storage);
  expect(readAllowedProviders()).toEqual(["claude"]);
  expect(() => clearAllowedProviders({ getItem: storage.getItem })).toThrow();
  clearAllowedProviders(storage);
  clearAllowedProviders(storage);
  expect(readAllowedProviders()).toEqual([]);
  expect(storage.getItem("unrelated")).toBe("keep");
});

test("an explicitly unavailable consent store cannot borrow permissions from another device", async () => {
  const storage = memoryStorage();
  storage.setItem(allowedProvidersStorageKey, '["claude"]');
  vi.stubGlobal("localStorage", storage);
  const { backend } = await open(new IDBFactory(), storage);
  const isolated = new SettingsData(backend, {});
  stores.push(isolated);
  expect(isolated.getSnapshot().allowedProviders).toEqual([]);
  expect(() => isolated.setAllowedProviders(["gemini"])).toThrow();
  expect(readAllowedProviders()).toEqual(["claude"]);
});

test("production Backend router denies by default and observes grants and revocation without reconstruction", async () => {
  const storage = memoryStorage();
  vi.stubGlobal("localStorage", storage);
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(
    'data: {"choices":[{"index":0,"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
    { headers: { "content-type": "text/event-stream" } }));
  const { backend, data } = await open(new IDBFactory(), storage, fetch);
  await data.setProviderOrder(["openRouter"]);
  await data.setKey("openRouter", "SYNTHETIC-ROUTER-TEST");
  const router = backend.router;
  const run = () => collect(router.respond("system", [user("hello")], [], NoTools));
  expect.soft((await run()).error).toMatchObject({ reason: { kind: "noneEnabled" } });
  expect.soft(fetch).toHaveBeenCalledTimes(0);
  fetch.mockClear();
  data.setAllowedProviders(["openRouter"]);
  expect((await run()).error).toBeUndefined();
  expect(fetch).toHaveBeenCalledTimes(1);
  fetch.mockClear();
  data.setAllowedProviders([]);
  expect.soft((await run()).error).toMatchObject({ reason: { kind: "noneEnabled" } });
  expect.soft(fetch).toHaveBeenCalledTimes(0);
});

test("production device removal erases consent and appearance with Settings closed, and reload starts fresh", async () => {
  const db = new IDBFactory(), storage = memoryStorage();
  vi.stubGlobal("localStorage", storage);
  const { backend, data } = await open(db, storage);
  data.setAllowedProviders(["openRouter"]);
  await data.setKey("openRouter", "SYNTHETIC-WIPE-TEST");
  await data.setLanguage("ms");
  storage.setItem(appearanceStorageKey, '{"scheme":"dark","textSize":5}');
  storage.setItem("unrelated", "keep");
  data.dispose();
  await backend.signOutAndRemoveData();
  expect.soft(storage.getItem(allowedProvidersStorageKey)).toBeNull();
  expect.soft(storage.getItem(appearanceStorageKey)).toBeNull();
  expect(storage.getItem("unrelated")).toBe("keep");
  const { data: fresh } = await open(db, storage);
  expect(fresh.getSnapshot().hasKey.openRouter).toBe(false);
  expect(fresh.getSnapshot().newScripts.language).toBe("en");
  expect.soft(fresh.getSnapshot().allowedProviders).toEqual([]);
});
