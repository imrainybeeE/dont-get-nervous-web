import { IDBFactory } from "fake-indexeddb";
import { afterEach, expect, test, vi } from "vitest";
import { Backend } from "../src/backend/Backend.ts";
import { CoachThreadStore, slowReplyAfter, watchWait, type CoachWait } from "../src/data/coach.ts";

const backends: Backend[] = [];
afterEach(() => {
  for (const backend of backends.splice(0)) backend.close();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const sse = (...chunks: unknown[]) => new Response(chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n");

test("Undo puts the coach's proposal back with its choice, so it can be used again", async () => {
  vi.stubGlobal("localStorage", { getItem: (key: string) => key === "dgn.allowedProviders" ? '["openRouter"]' : null });
  let calls = 0;
  const backend = await Backend.open({ indexedDB: new IDBFactory(), fetch: async () => ++calls === 1
    ? sse({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_1", function: { name: "propose_script_edit",
      arguments: JSON.stringify({ original: "Good morning", replacement: "Welcome", reason: "Warmer" }) } }] }, finish_reason: "tool_calls" }] })
    : sse({ choices: [{ index: 0, delta: { content: "Try this." }, finish_reason: "stop" }] }) });
  backends.push(backend);
  await backend.setSecret("openRouter", "synthetic-key");
  const { script } = await backend.scripts.create({ title: "Speech", body: "Good morning judges.", language: "en" });
  const store = new CoachThreadStore(backend, script.id);
  const unsubscribe = store.subscribe(() => {});
  await store.send("Warmer opening?");
  const proposal = store.getSnapshot().proposals[0]!;

  const edit = await store.accept(proposal.id);
  expect(store.getSnapshot().proposals).toEqual([]);
  expect(await store.undo(edit!)).toBe(true);
  expect(store.getSnapshot().proposals.map(shown => shown.id)).toEqual([proposal.id]);
  expect(await store.accept(proposal.id)).toMatchObject({ id: proposal.id });
  expect((await backend.scripts.script(script.id))?.script.body).toBe("Welcome judges.");
  unsubscribe();
});

test("the thinking line says a slow reply is slow, and when another model is tried, until text comes", () => {
  vi.useFakeTimers();
  const seen: (CoachWait | undefined)[] = [];
  const wait = watchWait(next => seen.push(next));
  wait.start();
  vi.advanceTimersByTime(slowReplyAfter - 1);
  expect(seen).toEqual([]);
  vi.advanceTimersByTime(1);
  expect(seen).toEqual(["slow"]);
  wait.switched("openRouter", "nvidia/backup:free");
  wait.heard();
  wait.switched("claude");
  wait.stop();
  expect(seen).toEqual(["slow", "anotherModel", undefined, "anotherAI", undefined]);
  expect(vi.getTimerCount()).toBe(0);
});
