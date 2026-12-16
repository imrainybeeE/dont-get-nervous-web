import { IDBFactory } from "fake-indexeddb";
import { afterEach, expect, test, vi } from "vitest";
import { ChatMessage, ProviderError, type ProviderErrorReason } from "../../src/CoachAgent/index.ts";
import { Backend } from "../src/backend/Backend.ts";
import { CoachThreadStore, skippedQuestions, type CoachThreadSnapshot } from "../src/data/coach.ts";

const backends: Backend[] = [];
const unsubscribers: (() => void)[] = [];
afterEach(() => {
  for (const unsubscribe of unsubscribers.splice(0)) unsubscribe();
  for (const backend of backends.splice(0)) backend.close();
  vi.unstubAllGlobals();
});

const key = "synthetic-coach-key-for-tests";
const neverFetch: typeof fetch = async () => { throw new Error("Unexpected request"); };
async function open(fetch: typeof globalThis.fetch = neverFetch, indexedDB = new IDBFactory()) {
  vi.stubGlobal("localStorage", { getItem: (key: string) => key === "dgn.allowedProviders" ? '["openRouter","claude"]' : null });
  const backend = await Backend.open({ indexedDB, fetch });
  backends.push(backend);
  return backend;
}
async function setup(fetch?: typeof globalThis.fetch) {
  const backend = await open(fetch);
  const { script } = await backend.scripts.create({
    title: "Speech", body: "Good morning judges. We practise every day.", language: "en",
  });
  const store = new CoachThreadStore(backend, script.id);
  const snapshots: CoachThreadSnapshot[] = [];
  const unsubscribe = store.subscribe(() => snapshots.push(store.getSnapshot()));
  unsubscribers.push(unsubscribe);
  await store.refresh();
  return { backend, script, store, snapshots, unsubscribe };
}

function sse(...chunks: unknown[]): Response {
  return new Response(chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n", {
    headers: { "content-type": "text/event-stream" },
  });
}
function delta(text: string, finish: string | null = null) {
  return { choices: [{ index: 0, delta: { content: text }, finish_reason: finish }] };
}
function claude(text: string): Response {
  const chunks = [
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
    { type: "message_delta", delta: { stop_reason: "end_turn" } },
    { type: "message_stop" },
  ];
  return new Response(chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

test("streams in order, commits once and announces completion", async () => {
  const { backend, script, store, snapshots } = await setup(async () => sse(delta("First "), delta("second"), delta(".", "stop")));
  await backend.setSecret("openRouter", key);
  expect(store.getSnapshot().thread).toBeUndefined();
  await store.send("Coach me.");
  const partials = snapshots.map(s => s.partialReply).filter(Boolean);
  expect(partials).toEqual(["First ", "First second", "First second."]);
  const state = store.getSnapshot();
  expect(state.messages.map(m => m.text)).toEqual(["Coach me.", "First second."]);
  expect(state.messages[1]?.provider).toBe("openRouter");
  expect(state.provider).toBe("openRouter");
  expect(state.partialReply).toBe("");
  expect(state.announcement).toEqual({ scriptID: script.id, message: state.messages[1] });
  expect(state.sending).toBe(false);
  expect(state.error).toBeUndefined();
  const threadID = state.thread?.id;
  expect(threadID).toBeDefined();
  if (!threadID) throw new Error("Missing thread");
  const stored = await backend.chat.messages(threadID);
  expect(stored.map(ChatMessage.text)).toEqual(["Coach me.", "First second."]);
  expect(stored[0]?.parts.some(p => p.kind === "context")).toBe(true);
  expect(JSON.stringify(snapshots)).not.toContain(key);
});

test("restores durable history after reopening and sends it in the next turn", async () => {
  const indexedDB = new IDBFactory();
  const backend = await open(neverFetch, indexedDB);
  const { script } = await backend.scripts.create({ title: "Speech", body: "Hello world.", language: "en" });
  const thread = await backend.chat.createThread(script.id, "Coach");
  const user = ChatMessage.make({ role: "user", parts: [{ kind: "text", text: "Coach me." }] });
  const answer = ChatMessage.make({ role: "assistant", parts: [{ kind: "text", text: "First second." }], provider: "openRouter" });
  await backend.chat.append(user, thread.id);
  await backend.chat.append(answer, thread.id);
  await backend.setSecret("openRouter", key);
  backend.close();
  const bodies: string[] = [];
  const reopened = await open(async (_input, init) => {
    bodies.push(String(init?.body));
    return sse(delta("Again.", "stop"));
  }, indexedDB);
  const restored = new CoachThreadStore(reopened, script.id);
  await restored.refresh();
  expect(restored.getSnapshot().thread?.id).toBe(thread.id);
  expect(restored.getSnapshot().messages).toEqual([
    { id: user.id, role: "user", text: "Coach me.", provider: undefined },
    { id: answer.id, role: "assistant", text: "First second.", provider: "openRouter" },
  ]);
  expect(restored.getSnapshot().announcement).toBeUndefined();
  await restored.send("Continue.");
  expect(bodies[0]).toContain("First second.");
  expect(bodies[0]).toContain("Coach me.");
  expect(await reopened.chat.threads(script.id)).toHaveLength(1);
  expect((await reopened.chat.messages(thread.id)).map(ChatMessage.text)).toEqual([
    "Coach me.", "First second.", "Continue.", "Again.",
  ]);
});

test("fallback discards an already visible partial and attributes the reply to Claude", async () => {
  const hosts: string[] = [];
  const { backend, store, snapshots } = await setup(async input => {
    const host = new URL(String(input)).hostname;
    hosts.push(host);
    return host === "openrouter.ai"
      ? sse(delta("Discard this "), { error: { code: 402, message: "Usage exhausted" } })
      : claude("Claude reply.");
  });
  await backend.setSecret("openRouter", key);
  await backend.setSecret("claude", "synthetic-claude-key");
  await store.send("Help.");
  expect(hosts).toEqual(["openrouter.ai", "api.anthropic.com"]);
  const discarded = snapshots.findIndex(s => s.partialReply === "Discard this ");
  const switched = snapshots.findIndex(s => s.providerNotes.some(n => n.provider === "claude"));
  expect(discarded).toBeGreaterThanOrEqual(0);
  expect(switched).toBeGreaterThan(discarded);
  expect(snapshots[switched]?.partialReply).toBe("");
  expect(store.getSnapshot().providerNotes).toEqual([{ provider: "claude", text: "Claude is answering." }]);
  expect(store.getSnapshot().messages.map(m => m.text)).toEqual(["Help.", "Claude reply."]);
  expect(store.getSnapshot().announcement?.message.provider).toBe("claude");
});

test("real tool proposals stay pending until accepted or rejected; tool history is persisted", async () => {
  let calls = 0;
  const { backend, script, store } = await setup(async () => {
    calls++;
    if (calls % 2 === 0) return sse(delta("Consider this change.", "stop"));
    const original = calls === 1 ? "Good morning" : "every day";
    const replacement = calls === 1 ? "Welcome" : "daily";
    return sse({ choices: [{ index: 0, delta: { tool_calls: [{
      index: 0, id: `call_${calls}`, function: { name: "propose_script_edit", arguments: JSON.stringify({ original, replacement, reason: "Concise" }) },
    }] }, finish_reason: "tool_calls" }] });
  });
  await backend.setSecret("openRouter", key);
  await store.send("Suggest an opening edit.");
  const first = store.getSnapshot().proposals[0];
  expect(first?.status).toBe("pending");
  if (!first) throw new Error("Missing proposal");
  expect((await backend.scripts.script(script.id))?.script.body).toBe(script.body);
  await store.accept(first.id);
  expect(store.getSnapshot().error).toBeUndefined();
  expect((await backend.scripts.script(script.id))?.script.body).toBe("Welcome judges. We practise every day.");
  expect(store.getSnapshot().proposals).toEqual([]);
  await store.send("Suggest another edit.");
  const second = store.getSnapshot().proposals[0];
  if (!second) throw new Error("Missing second proposal");
  expect(await store.reject(second.id)).toBe(true);
  expect(store.getSnapshot().error).toBeUndefined();
  expect(store.getSnapshot().proposals).toEqual([]);
  expect(await backend.chat.pending(script.id)).toEqual([]);
  // Undo of Keep mine offers the same edit again, and keeping it again sets it aside again.
  expect(await store.offerAgain(second.id)).toBe(true);
  expect(store.getSnapshot().proposals.map(proposal => proposal.id)).toEqual([second.id]);
  expect(await store.reject(second.id)).toBe(true);
  expect(store.getSnapshot().proposals).toEqual([]);
  expect((await backend.scripts.script(script.id))?.script.body).toBe("Welcome judges. We practise every day.");
  await store.accept(second.id);
  expect(store.getSnapshot().error).toEqual({ source: "storage", kind: "proposalNotPending" });
  const thread = store.getSnapshot().thread;
  if (!thread) throw new Error("Missing thread");
  const history = await backend.chat.messages(thread.id);
  expect(history).toHaveLength(8);
  expect(history.flatMap(m => m.parts).filter(p => p.kind === "toolCall")).toHaveLength(2);
  expect(history.flatMap(m => m.parts).filter(p => p.kind === "toolResult")).toHaveLength(2);
  expect(store.getSnapshot().messages).toHaveLength(4);
});

test("Undo after Use this puts the student's words back, even after other edits, and refuses once they're gone", async () => {
  let calls = 0;
  const { backend, script, store } = await setup(async () => {
    calls++;
    if (calls % 2 === 0) return sse(delta("Try this.", "stop"));
    return sse({ choices: [{ index: 0, delta: { tool_calls: [{
      index: 0, id: `call_${calls}`, function: { name: "propose_script_edit", arguments: JSON.stringify({ original: "Good morning", replacement: "Welcome", reason: "Warmer" }) },
    }] }, finish_reason: "tool_calls" }] });
  });
  await backend.setSecret("openRouter", key);
  const body = async () => (await backend.scripts.script(script.id))?.script.body;
  const propose = async () => {
    await store.send("Warmer opening?");
    const proposal = store.getSnapshot().proposals[0];
    if (!proposal) throw new Error("Missing proposal");
    return proposal;
  };

  const edit = await store.accept((await propose()).id);
  expect(await body()).toBe("Welcome judges. We practise every day.");
  if (!edit) throw new Error("Use this returned nothing to undo");
  expect(await store.undo(edit)).toBe(true);
  expect(await body()).toBe(script.body);

  const again = await store.accept((await propose()).id);
  if (!again) throw new Error("Use this returned nothing to undo");
  await backend.scripts.update(script.id, { body: "Welcome judges. We practise every single day." });
  expect(await store.undo(again)).toBe(true);
  expect(await body()).toBe("Good morning judges. We practise every single day.");

  const last = await store.accept((await propose()).id);
  if (!last) throw new Error("Use this returned nothing to undo");
  await backend.scripts.update(script.id, { body: "Hello judges. We practise every single day." });
  expect(await store.undo(last)).toBe(false);
  expect(await body()).toBe("Hello judges. We practise every single day.");
  expect(await store.reject("not-a-proposal")).toBe(false);
});

test.each(["stop", "unmount"] as const)("%s aborts an in-flight fetch, settles and keeps the user message", async action => {
  let started!: (signal: AbortSignal) => void;
  const entered = new Promise<AbortSignal>(resolve => { started = resolve; });
  const { backend, store, unsubscribe } = await setup(async (_input, init) => {
    const signal = init?.signal;
    if (!signal) throw new Error("Missing signal");
    started(signal);
    return new Promise<Response>((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  });
  await backend.setSecret("openRouter", key);
  const turn = store.send("Stop me.");
  const signal = await entered;
  // Fetch may start before the repository commits the user event.
  await vi.waitFor(() => expect(store.getSnapshot().messages.map(m => m.text)).toEqual(["Stop me."]));
  if (action === "stop") store.stop();
  else unsubscribe();
  await turn;
  expect(signal.aborted).toBe(true);
  expect(store.getSnapshot().sending).toBe(false);
  expect(store.getSnapshot().partialReply).toBe("");
  expect(store.getSnapshot().announcement).toBeUndefined();
  expect(store.getSnapshot().error).toBeUndefined();
  const thread = store.getSnapshot().thread;
  if (!thread) throw new Error("Missing thread");
  expect((await backend.chat.messages(thread.id)).map(ChatMessage.text)).toEqual(["Stop me."]);
});

test("synchronous subscription replay does not abort an active turn", async () => {
  let complete!: (response: Response) => void;
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const { backend, store, unsubscribe } = await setup(async () => {
    entered();
    return new Promise<Response>(resolve => { complete = resolve; });
  });
  await backend.setSecret("openRouter", key);
  const turn = store.send("Continue.");
  await started;
  unsubscribe();
  unsubscribers.push(store.subscribe(() => undefined));
  await Promise.resolve();
  complete(sse(delta("Done.", "stop")));
  await turn;
  expect(store.getSnapshot().announcement?.message.text).toBe("Done.");
});

test("Stop after a visible delta cancels the body and rejects a concurrent send", async () => {
  let cancelled = false;
  let calls = 0;
  const { backend, store, snapshots } = await setup(async () => {
    calls++;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(delta("Partial reply"))}\n\n`));
      },
      cancel() { cancelled = true; },
    });
    return new Response(stream, { headers: { "content-type": "text/event-stream" } });
  });
  await backend.setSecret("openRouter", key);
  const turn = store.send("Original question.");
  await vi.waitFor(() => expect(store.getSnapshot().partialReply).toBe("Partial reply"));
  await store.send("A duplicate question.");
  store.stop();
  await turn;
  expect(cancelled).toBe(true);
  expect(calls).toBe(1);
  expect(store.getSnapshot().messages.map(m => m.text)).toEqual(["Original question."]);
  expect(store.getSnapshot().partialReply).toBe("");
  expect(store.getSnapshot().announcement).toBeUndefined();
  expect(snapshots.some(s => s.error !== undefined)).toBe(false);
});

test("Stop during a durable message append keeps history and the snapshot consistent", async () => {
  const { backend, store } = await setup(async () => sse(delta("Done.", "stop")));
  await backend.setSecret("openRouter", key);
  const append = backend.chat.append.bind(backend.chat);
  let writing!: () => void;
  let release!: () => void;
  const started = new Promise<void>(resolve => { writing = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  vi.spyOn(backend.chat, "append").mockImplementation(async (message, threadID) => {
    if (message.role === "assistant") {
      writing();
      await gate;
    }
    await append(message, threadID);
  });
  const turn = store.send("Coach me.");
  await started;
  store.stop();
  release();
  await turn;
  const thread = store.getSnapshot().thread;
  if (!thread) throw new Error("Missing thread");
  expect(store.getSnapshot().messages.map(m => m.text)).toEqual(["Coach me.", "Done."]);
  expect((await backend.chat.messages(thread.id)).map(ChatMessage.text)).toEqual(["Coach me.", "Done."]);
  expect(store.getSnapshot().announcement).toBeUndefined();
});

test("provider-echoed keys across chunks and opaque metadata never enter render state", async () => {
  const { backend, store, snapshots } = await setup(async () => sse(
    delta("Reply " + key.slice(0, 12)),
    delta(key.slice(12)),
    { choices: [{ delta: { reasoning_details: [{ type: "reasoning.text", text: key }] }, finish_reason: "stop" }] },
  ));
  await backend.setSecret("openRouter", key);
  await store.send("Reply.");
  expect(store.getSnapshot().messages.at(-1)?.text).toBe("Reply [redacted]");
  expect(JSON.stringify(snapshots)).not.toContain(key);
  expect(JSON.stringify(snapshots)).not.toContain("reasoning_details");
});

test("Try again answers the message that failed without a second copy of it", async () => {
  let refuse = true;
  const sent: unknown[] = [];
  const { backend, store } = await setup(async (_input, init) => {
    sent.push(JSON.parse(String(init?.body)).messages);
    return refuse ? new Response(JSON.stringify({ error: { code: 401, message: "No auth credentials found" } }), { status: 401 }) : sse(delta("Here you go.", "stop"));
  });
  await backend.setSecret("openRouter", key);
  await store.send("Help with my ending.");
  expect(store.getSnapshot().error).toEqual({ source: "provider", kind: "invalidKey" });
  refuse = false;
  await store.retry();
  expect(store.getSnapshot().error).toBeUndefined();
  expect(store.getSnapshot().messages.map(m => m.text)).toEqual(["Help with my ending.", "Here you go."]);
  const thread = store.getSnapshot().thread;
  if (!thread) throw new Error("Missing thread");
  expect((await backend.chat.messages(thread.id)).map(ChatMessage.text)).toEqual(["Help with my ending.", "Here you go."]);
  const asked = (sent.at(-1) as { role: string; content: unknown }[]).filter(m => m.role === "user");
  expect(asked).toHaveLength(1);
});

test("Try again after an answer that offered a drill and then failed stores the message once and keeps the drill", async () => {
  let calls = 0;
  const sent: unknown[] = [];
  const { backend, script, store } = await setup(async (_input, init) => {
    calls++;
    sent.push(JSON.parse(String(init?.body)).messages);
    if (calls === 1) return sse({ choices: [{ index: 0, delta: { tool_calls: [{
      index: 0, id: "call_drill", function: { name: "suggest_drill", arguments: JSON.stringify({ start_sentence: 1, end_sentence: 1, reason: "This line slipped." }) },
    }] }, finish_reason: "tool_calls" }] });
    if (calls === 2) return new Response(JSON.stringify({ error: { code: 401, message: "No auth credentials found" } }), { status: 401 });
    return sse(delta("Here you go.", "stop"));
  });
  await backend.setSecret("openRouter", key);
  await store.send("Help with my opening.");
  expect(store.getSnapshot().error).toEqual({ source: "provider", kind: "invalidKey" });
  expect(store.getSnapshot().drill?.reason).toBe("This line slipped.");
  // A reload: a new store reads the saved conversation, which still holds the offer the failed answer made.
  const reloaded = new CoachThreadStore(backend, script.id);
  await reloaded.refresh();
  expect(reloaded.getSnapshot().drill?.reason, "the drill offer survives a reload").toBe("This line slipped.");
  expect(reloaded.getSnapshot().drill?.sentences).toEqual({ lowerBound: 0, upperBound: 1 });
  await reloaded.retry();
  expect(reloaded.getSnapshot().error).toBeUndefined();
  expect(reloaded.getSnapshot().drill?.reason, "the drill offer stays").toBe("This line slipped.");
  const again = new CoachThreadStore(backend, script.id);
  await again.refresh();
  expect(again.getSnapshot().drill?.reason, "and still after another reload, now that it's answered").toBe("This line slipped.");
  const thread = reloaded.getSnapshot().thread;
  if (!thread) throw new Error("Missing thread");
  const stored = await backend.chat.messages(thread.id);
  expect(stored.filter(message => message.role === "user" && ChatMessage.text(message)).map(ChatMessage.text)).toEqual(["Help with my opening."]);
  expect((sent.at(-1) as { role: string; content: unknown }[]).filter(m => m.role === "user" && JSON.stringify(m.content).includes("Help with my opening."))).toHaveLength(1);
});

test("missing key and private endpoint errors are typed without response text", async () => {
  const { backend, store, snapshots } = await setup(async () => new Response(JSON.stringify({
    error: { message: "No eligible endpoints for " + key },
  }), { status: 404 }));
  await store.send("Without a key.");
  expect(store.getSnapshot().error).toEqual({ source: "provider", kind: "missingKey" });
  await backend.setSecret("openRouter", key);
  await store.send("No private endpoint.");
  expect(store.getSnapshot().error).toEqual({ source: "provider", kind: "noPrivateEndpoint" });
  expect(JSON.stringify(snapshots)).not.toContain(key);
});

test.each<ProviderErrorReason>([
  { kind: "invalidKey" },
  { kind: "noneEnabled" },
  { kind: "usageExhausted", message: key },
  { kind: "offline" },
  { kind: "rateLimited", retryAfter: 10 },
  { kind: "overloaded", retryAfter: 12 },
  { kind: "tryAgainLater", retryAfter: 15 },
  { kind: "timeout" },
  { kind: "providerNotAllowed" },
  { kind: "badResponse", message: key },
  { kind: "refused", message: key },
  { kind: "http", status: 500, message: key, retryAfter: 5 },
])("preserves typed provider reason $kind without retaining the error object", async reason => {
  // Inject a failing agent at its public send boundary to cover errors which otherwise
  // require long network deadlines or changing device consent during a request.
  const { backend, store, snapshots, script } = await setup();
  const agent = backend.createCoachAgent(script);
  vi.spyOn(backend, "createCoachAgent").mockReturnValue(agent);
  vi.spyOn(agent, "send").mockImplementation(() => { throw new ProviderError(reason); });
  await store.send("Help.");
  expect(store.getSnapshot().error).toEqual({
    source: "provider", kind: reason.kind, ...("retryAfter" in reason ? { retryAfter: reason.retryAfter } : {}),
  });
  expect(JSON.stringify(snapshots)).not.toContain(key);
  expect(store.getSnapshot().sending).toBe(false);
});

test("a question that a later question followed before any reply is marked as skipped", () => {
  const said = (id: string, role: "me" | "coach") => ({ id, role });
  expect([...skippedQuestions([said("a", "me"), said("b", "me"), said("c", "coach"), said("d", "me"), said("e", "me"), said("f", "me")], "me")]).toEqual(["a", "d", "e"]);
  expect(skippedQuestions([said("a", "me"), said("b", "coach")], "me").size).toBe(0);
});
