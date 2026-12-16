import { IDBFactory } from "fake-indexeddb";
import { afterEach, expect, test, vi } from "vitest";
import { Judge } from "../../src/CoachAgent/index.ts";
import { AnswerSession } from "../../src/Rehearsal/index.ts";
import { HeardWord } from "../../src/ScriptTracking/index.ts";
import { FakeSpeech } from "../../test/Rehearsal/Fakes.ts";
import { Backend } from "../src/backend/Backend.ts";
import { JudgeRoundStore, type JudgeRoundSnapshot } from "../src/data/judge.ts";

const opened: Backend[] = [];
const stores: JudgeRoundStore[] = [];
const unsubscribers: (() => void)[] = [];
afterEach(async () => {
  for (const unsubscribe of unsubscribers.splice(0)) unsubscribe();
  for (const store of stores.splice(0)) await store.stop();
  for (const backend of opened.splice(0)) backend.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const question = { question: "Why practise every day?", sentences: [2] };
const nextQuestion = { question: "What makes a good rehearsal?", sentences: [1] };
const feedback = { coverage: "partial", strengths: "You gave a reason.", nextTime: "Use evidence from the speech.", sentences: ["S2", 2, 999] };

function sse(value: unknown): Response {
  return new Response("data: " + JSON.stringify({ choices: [{ index: 0, delta: { content: JSON.stringify(value) }, finish_reason: "stop" }] }) + "\n\ndata: [DONE]\n\n", {
    headers: { "content-type": "text/event-stream" },
  });
}

async function open(indexedDB: IDBFactory, fetch: typeof globalThis.fetch) {
  vi.stubGlobal("localStorage", { getItem: (key: string) => key === "dgn.allowedProviders" ? '["openRouter"]' : null });
  const backend = await Backend.open({ indexedDB, fetch });
  opened.push(backend);
  return backend;
}

async function setup(replies: unknown[], indexedDB = new IDBFactory()) {
  const bodies: string[] = [];
  const backend = await open(indexedDB, async (_input, init) => {
    bodies.push(String(init?.body));
    if (!replies.length) throw new Error("Unexpected AI request");
    return sse(replies.shift());
  });
  await backend.setSecret("openRouter", "synthetic-judge-key");
  await backend.settings.update(settings => { settings.ai.judgeDifficulty = "tough"; });
  const { script } = await backend.scripts.create({
    title: "Speech", body: "Good morning judges. We practise every day.", language: "en",
  });
  const sources: FakeSpeech[] = [];
  const factory = vi.spyOn(backend, "createAnswerSession").mockImplementation(script => {
    const speech = new FakeSpeech();
    sources.push(speech);
    return new AnswerSession({ script, speech, contextualStrings: [] });
  });
  const store = new JudgeRoundStore(backend, script.id);
  stores.push(store);
  const snapshots: JudgeRoundSnapshot[] = [];
  const unsubscribe = store.subscribe(() => snapshots.push(store.getSnapshot()));
  unsubscribers.push(unsubscribe);
  await store.refresh();
  return { backend, script, sources, factory, store, snapshots, unsubscribe, bodies, indexedDB };
}

async function answer(store: JudgeRoundStore, sources: FakeSpeech[]) {
  await store.start();
  const source = sources.at(-1);
  if (!source) throw new Error("No answer capture");
  source.send({ kind: "final", at: 1, words: [HeardWord.make("Practice", 0, 1, 1)] });
  await vi.waitFor(() => expect(store.getSnapshot().transcript).toBe("Practice"));
  return source;
}

test("shows the question, listens, shows the live answer and persists grounded feedback per tab", async () => {
  const { backend, script, sources, factory, store, snapshots, bodies, indexedDB } = await setup([question, feedback]);
  const initial = store.getSnapshot();
  expect(store.getSnapshot()).toBe(initial);
  expect(factory).not.toHaveBeenCalled();
  const starting = store.start();
  expect(store.getSnapshot().phase).toBe("asking");
  expect(factory).not.toHaveBeenCalled();
  await starting;
  expect(store.getSnapshot()).toMatchObject({ phase: "listening", question: { text: question.question } });
  expect((await backend.judges.sessions(script.id))[0]?.exchanges[0]?.question.text).toBe(question.question);
  const source = sources[0]!;
  expect(source.requests).toHaveLength(1);
  source.send({ kind: "volatile", at: 0, words: [HeardWord.make("Practise", 0, 0.5, 1)] });
  await vi.waitFor(() => expect(store.getSnapshot().transcript).toBe("Practise"));
  source.send({ kind: "final", at: 1, words: [HeardWord.make("Practice", 0, 1, 1)] });
  await vi.waitFor(() => expect(store.getSnapshot().transcript).toBe("Practice"));
  await Promise.all([store.finishAnswer(), store.finishAnswer()]);
  const state = store.getSnapshot();
  expect(state.phase).toBe("feedback");
  expect(state.error).toBeUndefined();
  expect(state.feedback).toEqual({ ...feedback, sentences: [1] });
  expect(state.feedbackSentences).toEqual([{ index: 1, text: "We practise every day." }]);
  expect(state.pastRounds).toHaveLength(1);
  expect(state.pastRounds[0]?.difficulty).toBe("tough");
  expect(state.pastRounds[0]?.exchanges[0]?.answer?.text).toBe("Practice");
  expect(state.pastRounds[0]?.exchanges[0]?.feedback).toEqual(state.feedback);
  expect(source.stops).toBe(1);
  expect(bodies).toHaveLength(2);
  expect(bodies[0]).toContain("Probe evidence");
  expect(bodies[1]).toContain("Practice");
  expect(snapshots.map(s => s.phase)).toEqual(expect.arrayContaining(["asking", "listening", "assessing", "feedback"]));

  const { script: other } = await backend.scripts.create({ title: "Other", body: "Other speech.", language: "en" });
  const reopened = await open(indexedDB, async () => { throw new Error("Unexpected request"); });
  const restored = new JudgeRoundStore(reopened, script.id);
  await restored.refresh();
  expect(restored.getSnapshot().pastRounds).toEqual(state.pastRounds);
  const otherStore = new JudgeRoundStore(reopened, other.id);
  await otherStore.refresh();
  expect(otherStore.getSnapshot().pastRounds).toEqual([]);
});

test("rejects provider model answers before feedback reaches the UI or storage; retry assesses the same saved answer", async () => {
  const leaked = { ...feedback, modelAnswer: "MODEL ANSWER LEAK" };
  const scripted = { ...feedback, nextTime: "You should say: I practise every day." };
  const { store, sources, backend, script, bodies, snapshots } = await setup([question, leaked, scripted, feedback]);
  await answer(store, sources);
  await store.finishAnswer();
  expect(store.getSnapshot().error).toMatchObject({ source: "provider", kind: "badResponse" });
  expect(store.getSnapshot().feedback).toBeUndefined();
  expect(JSON.stringify(snapshots)).not.toContain("MODEL ANSWER LEAK");
  expect(JSON.stringify(snapshots)).not.toContain("You should say");
  const saved = (await backend.judges.sessions(script.id))[0];
  expect(saved?.exchanges[0]?.answer?.text).toBe("Practice");
  expect(saved?.exchanges[0]?.feedback).toBeUndefined();
  await store.retry();
  expect(store.getSnapshot().phase).toBe("feedback");
  expect(store.getSnapshot().pastRounds).toHaveLength(1);
  expect(store.getSnapshot().pastRounds[0]?.id).toBe(saved?.id);
  expect(store.getSnapshot().pastRounds[0]?.exchanges[0]?.id).toBe(saved?.exchanges[0]?.id);
  expect(sources).toHaveLength(1);
  expect(bodies).toHaveLength(4);
});

test("stopping while the question is being asked aborts the AI and never opens the microphone", async () => {
  const { store, factory, backend, script } = await setup([]);
  const asking = vi.spyOn(Judge.prototype, "ask").mockImplementation(async (_script, _difficulty, _earlier, signal) => {
    await new Promise<void>((_resolve, reject) => {
      if (signal?.aborted) reject(signal.reason);
      else signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
    throw new Error("Unreachable");
  });
  const starting = store.start();
  await vi.waitFor(() => expect(asking).toHaveBeenCalledOnce());
  await Promise.all([store.stop(), store.stop(), starting]);
  expect(asking.mock.calls[0]?.[3]?.aborted).toBe(true);
  expect(factory).not.toHaveBeenCalled();
  expect(store.getSnapshot()).toMatchObject({ phase: "idle", question: undefined, error: undefined });
  expect(await backend.judges.sessions(script.id)).toEqual([]);
});

test("skip stops a listening microphone without assessing and asks a different question using history", async () => {
  const { store, sources, bodies, backend, script } = await setup([question, nextQuestion]);
  const source = await answer(store, sources);
  await store.skipQuestion();
  expect(source.stops).toBe(1);
  expect(store.getSnapshot().question?.text).toBe(nextQuestion.question);
  expect(bodies[1]).toContain(question.question);
  expect(sources).toHaveLength(2);
  expect(store.getSnapshot().transcript).toBe("");
  await store.stop();
  expect(sources[1]?.stops).toBe(1);
  const rounds = await backend.judges.sessions(script.id);
  expect(rounds).toHaveLength(2);
  expect(rounds.every(round => !round.exchanges[0]?.answer)).toBe(true);
});

test("subscription replay does not cancel or duplicate a round; real unmount stops capture", async () => {
  const { store, sources, unsubscribe, bodies } = await setup([question]);
  const source = await answer(store, sources);
  unsubscribe();
  const resubscribed = store.subscribe(() => undefined);
  await Promise.resolve();
  expect(store.getSnapshot().phase).toBe("listening");
  expect(source.stops).toBe(0);
  expect(bodies).toHaveLength(1);
  resubscribed();
  await vi.waitFor(() => expect(store.getSnapshot().phase).toBe("idle"));
  expect(source.stops).toBe(1);
  expect(bodies).toHaveLength(1);
});

test("stop while recognition connects waits for the late microphone to close", async () => {
  const { store, script, factory, bodies } = await setup([question]);
  const source = new FakeSpeech();
  let connect!: () => void;
  const gate = new Promise<void>(resolve => { connect = resolve; });
  const start = source.start.bind(source);
  vi.spyOn(source, "start").mockImplementation(async request => {
    await gate;
    return start(request);
  });
  factory.mockImplementation(() => new AnswerSession({ script, speech: source, contextualStrings: [] }));
  const starting = store.start();
  await vi.waitFor(() => expect(source.start).toHaveBeenCalledOnce());
  const stopping = store.stop();
  await Promise.resolve();
  expect(store.getSnapshot().stopping).toBe(true);
  connect();
  await Promise.all([starting, stopping]);
  expect(source.requests).toHaveLength(1);
  expect(source.stops).toBe(1);
  expect(store.getSnapshot().phase).toBe("idle");
  expect(bodies).toHaveLength(1);
});

test("stop during assessment aborts the provider turn and preserves only the submitted answer", async () => {
  const { store, sources, backend, script } = await setup([question]);
  const assessment = vi.spyOn(Judge.prototype, "assess").mockImplementation(async (_answer, _question, _script, _difficulty, _earlier, signal) => {
    await new Promise<void>((_resolve, reject) => {
      if (signal?.aborted) reject(signal.reason);
      else signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
    throw new Error("Unreachable");
  });
  const source = await answer(store, sources);
  const finishing = store.finishAnswer();
  await vi.waitFor(() => expect(assessment).toHaveBeenCalledOnce());
  await Promise.all([store.stop(), finishing]);
  expect(assessment.mock.calls[0]?.[5]?.aborted).toBe(true);
  expect(source.stops).toBe(1);
  expect(store.getSnapshot().phase).toBe("idle");
  expect(store.getSnapshot().feedback).toBeUndefined();
  const saved = (await backend.judges.sessions(script.id))[0]?.exchanges[0];
  expect(saved?.answer?.text).toBe("Practice");
  expect(saved?.feedback).toBeUndefined();
});

test("stop invalidates a skip that is waiting for microphone shutdown", async () => {
  const { store, sources, bodies } = await setup([question]);
  const source = await answer(store, sources);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const original = source.stop.bind(source);
  vi.spyOn(source, "stop").mockImplementation(async () => { await gate; await original(); });
  const skipping = store.skipQuestion();
  await vi.waitFor(() => expect(source.stop).toHaveBeenCalledOnce());
  const stopping = store.stop();
  release();
  await Promise.all([skipping, stopping]);
  expect(store.getSnapshot().phase).toBe("idle");
  expect(bodies).toHaveLength(1);
});

test("a missing key is typed, opens no microphone, and can retry after settings change", async () => {
  const { store, factory, backend, bodies } = await setup([question]);
  await backend.setSecret("openRouter", undefined);
  await store.start();
  expect(store.getSnapshot().error).toMatchObject({ source: "provider", kind: "missingKey", message: { action: "openSettings.ai" } });
  expect(factory).not.toHaveBeenCalled();
  expect(bodies).toHaveLength(0);
  await backend.setSecret("openRouter", "synthetic-judge-key");
  await store.retry();
  expect(store.getSnapshot().phase).toBe("listening");
  expect(store.getSnapshot().error).toBeUndefined();
});

test("a demo answer says the question's sentence and is assessed when the replay ends", async () => {
  const bodies: string[] = [];
  const replies: unknown[] = [{ question: "Why practise?", sentences: [2] }, feedback]; // the AI numbers sentences from 1
  const backend = await open(new IDBFactory(), async (_input, init) => { bodies.push(String(init?.body)); return sse(replies.shift()); });
  await backend.setSecret("openRouter", "synthetic-judge-key");
  const { script } = await backend.scripts.create({ title: "Speech", body: "Good morning judges. We practise every day.", language: "en" });
  const store = new JudgeRoundStore(backend, script.id, { speech: { demo: true, demoSpeed: 50 } });
  stores.push(store);
  unsubscribers.push(store.subscribe(() => {}));
  await store.start();
  await vi.waitFor(() => expect(store.getSnapshot().phase).toBe("feedback"), { timeout: 5000 });
  expect(store.getSnapshot().error).toBeUndefined();
  const answer = store.getSnapshot().pastRounds[0]?.exchanges[0]?.answer?.text ?? "";
  expect(answer.toLowerCase()).toContain("practise every day");
  expect(answer.toLowerCase()).not.toContain("morning");
});

test("closing the round after a failure clears the error, so reopening it offers a fresh question", async () => {
  const { store, backend } = await setup([question]);
  await backend.setSecret("openRouter", undefined);
  await store.start();
  expect(store.getSnapshot().error).toMatchObject({ kind: "missingKey" });
  await store.stop();
  expect(store.getSnapshot()).toMatchObject({ phase: "idle", error: undefined });
  await backend.setSecret("openRouter", "synthetic-judge-key");
  await store.start();
  expect(store.getSnapshot().phase).toBe("listening");
});
