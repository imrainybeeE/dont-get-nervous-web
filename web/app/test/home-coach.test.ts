import { IDBFactory } from "fake-indexeddb";
import { afterEach, expect, test, vi } from "vitest";
import { ChatMessage } from "../../src/CoachAgent/index.ts";
import { Backend } from "../src/backend/Backend.ts";
import { createDocumentActions } from "../src/data/documents.ts";
import { HomeCoachStore, homeCoachStorageKey, libraryDigest } from "../src/data/homeCoach.ts";

const backends: Backend[] = [];
afterEach(() => {
  for (const backend of backends.splice(0)) backend.close();
  vi.unstubAllGlobals();
});
function memory(): Storage {
  const values = new Map<string, string>();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value); }, removeItem: key => { values.delete(key); },
    clear: () => values.clear(), key: () => null, get length() { return values.size; } };
}
/** The device's AI consent, as the backend reads it: OpenRouter allowed unless a test turns it off. */
let allowed = '["openRouter"]';
async function library(fetch: typeof globalThis.fetch) {
  allowed = '["openRouter"]';
  const documentStorage = { getItem: (key: string) => key === "dgn.allowedProviders" ? allowed : null };
  const backend = await Backend.open({ indexedDB: new IDBFactory(), documentStorage, fetch });
  backends.push(backend);
  await backend.setSecret("openRouter", "synthetic-home-coach-credential");
  const actions = createDocumentActions(backend);
  const pitch = await actions.createDocument({ kind: "text", title: "Science fair pitch", body: "Good morning, judges. Today I want to talk about plastic.", language: "en" });
  const ucapan = await actions.createDocument({ kind: "text", title: "Ucapan hari guru", body: "Selamat pagi semua guru dan rakan.", language: "ms" });
  if (!pitch.ok || !ucapan.ok) throw new Error("setup");
  const tab = pitch.value.tabs[0]!.script.id;
  const thread = await backend.chat.createThread(tab, "Coach");
  await backend.chat.append(ChatMessage.make({ role: "user", parts: [{ kind: "text", text: "My opening keeps slipping." }] }), thread.id);
  await backend.chat.append(ChatMessage.make({ role: "assistant", parts: [{ kind: "text", text: "Drill S1 three times." }] }), thread.id);
  return backend;
}
const sse = (...words: string[]) => new Response(
  [...words.map(content => ({ choices: [{ index: 0, delta: { content }, finish_reason: null }] })), { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }]
    .map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });

test("the digest names every speech, its tabs and language, and the latest messages of its own coach chat", async () => {
  const backend = await library(async () => { throw new Error("Unexpected request"); });
  const digest = await libraryDigest(backend);
  expect(digest).toContain("Speech “Science fair pitch”");
  expect(digest).toContain("Speech “Ucapan hari guru”");
  expect(digest).toMatch(/Tab “.+” · Malay · 6 words/);
  expect(digest).toContain("Student: My opening keeps slipping.");
  expect(digest).toContain("Coach: Drill S1 three times.");
  expect(digest).toContain("No rehearsals yet.");
});

test("a Home question goes out with the digest, the reply is shown, and the conversation stays on the device", async () => {
  const bodies: { messages: { role: string; content: unknown }[] }[] = [];
  const backend = await library(async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return sse("Your pitch ", "opening is the one to drill.");
  });
  const storage = memory();
  const store = new HomeCoachStore(backend, storage);
  await store.send("Which speech needs work?");
  const sent = JSON.stringify(bodies.at(-1)?.messages);
  expect(sent).toContain("Science fair pitch");
  expect(sent).toContain("My opening keeps slipping.");
  expect(store.getSnapshot()).toMatchObject({ sending: false, error: undefined,
    messages: [{ role: "user", text: "Which speech needs work?" }, { role: "assistant", text: "Your pitch opening is the one to drill." }] });
  expect(JSON.parse(storage.getItem(homeCoachStorageKey) ?? "[]")).toHaveLength(2);
  expect(new HomeCoachStore(backend, storage).getSnapshot().messages, "a reload keeps the conversation").toHaveLength(2);

  await store.send("And the Malay one?");
  const second = bodies.at(-1)!.messages;
  const digests = JSON.stringify(second).split("The student's speeches:").length - 1;
  expect(digests, "only the newest question carries the digest").toBe(1);
});

test("with the AI off on this device, the question waits and says so", async () => {
  const backend = await library(async () => { throw new Error("Unexpected request"); });
  allowed = "[]";
  const store = new HomeCoachStore(backend, memory());
  await store.send("Hello?");
  expect(store.getSnapshot()).toMatchObject({ sending: false, error: { source: "provider", kind: "noneEnabled" },
    messages: [{ role: "user", text: "Hello?" }] });
});
