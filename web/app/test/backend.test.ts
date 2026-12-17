import "../src/backend/services.ts";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, expect, test, vi } from "vitest";
import { Backend } from "../src/backend/Backend.ts";
import { buildDemoTranscript, DemoSpeechSource } from "../src/backend/DemoSpeechSource.ts";
import { ChatMessage, JudgeExchange, JudgeQuestion, type RouterEvent } from "../../src/CoachAgent/index.ts";
import { FadeSettings, HintLevel, HintSettings } from "../../src/Memorise/index.ts";
import { TakeMode } from "../../src/RehearsalAnalysis/index.ts";
import { Script, ScriptDocument } from "../../src/ScriptModel/index.ts";
import { HeardWord, TokenStatus, type RecognitionRequest, type TranscriptEvent } from "../../src/ScriptTracking/index.ts";
import { JudgeSession, SecretItem, DeviceSecretStore } from "../../src/Storage/index.ts";
import { RecordingJournal } from "../../src/Support/RecordingJournal.ts";
import { FakeBrowser } from "../../test/SpeechIO/FakeBrowser.ts";
import fixtureText from "../../fixtures/tracking/en-clean.json?raw";
import pitchEnglish from "../../../samples/pitch-en.txt?raw";
import pitchMalay from "../../../samples/pitch-ms.txt?raw";
import pitchMandarin from "../../../samples/pitch-zh.txt?raw";

const request: RecognitionRequest = { language: "en", localeIdentifier: "en-SG", contextualStrings: [] };
const noTools = { execute: async () => ({ content: "", isError: false }) };
const unopenedFetch: typeof fetch = async () => { throw new Error("Unexpected network request"); };
const opened: Backend[] = [];

async function open(options: Parameters<typeof Backend.open>[0] = {}): Promise<Backend> {
  const backend = await Backend.open({ indexedDB: new IDBFactory(), fetch: unopenedFetch, ...options });
  opened.push(backend);
  return backend;
}

async function collect<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const events: T[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

function fakeTime(): void {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  for (const backend of opened.splice(0)) backend.close();
});

test("fresh backend stays local and samples are opt-in, multilingual and idempotent", async () => {
  const backend = await open();
  expect(await backend.scripts.all()).toEqual([]);
  expect(backend.syncEngine).toBeUndefined();
  expect(await backend.startSync(backend.createGoogleAuth({ clientID: "test.apps.googleusercontent.com" }))).toBeUndefined();
  expect(backend.importer.fromText("Title: Hello\n\nGood morning.").title).toBe("Hello");
  const [samples, repeated] = await Promise.all([backend.addSampleScripts(), backend.addSampleScripts()]);
  expect(samples.map(({ script }) => [script.language, script.body])).toEqual([
    ["en", pitchEnglish], ["ms", pitchMalay], ["zh", pitchMandarin],
  ]);
  expect(samples.map(({ script }) => script.id)).toEqual(repeated.map(({ script }) => script.id));
  expect((await backend.addSampleScripts()).map(({ script }) => script.id)).toEqual(samples.map(({ script }) => script.id));
  expect(await backend.scripts.all()).toHaveLength(3);
});

test("persistent storage is only checked on open, and requested when asked", async () => {
  let granted = false;
  const storage = { persisted: vi.fn(async () => granted), persist: vi.fn(async () => (granted = true)) };
  const backend = await open({ storage });
  expect(await backend.storageIsPersistent()).toBe(false);
  expect(storage.persist).not.toHaveBeenCalled();
  expect(await backend.requestPersistentStorage()).toBe(true);
  expect(await backend.requestPersistentStorage()).toBe(true);
  expect(storage.persist).toHaveBeenCalledTimes(1);

  const refusing = await open({ storage: { persisted: async () => false, persist: async () => { throw new Error("blocked"); } } });
  expect(await refusing.requestPersistentStorage()).toBe(false);
});

test("Safari consent is explicit, device-local, persisted and read again on retry", async () => {
  const indexedDB = new IDBFactory();
  const backend = await open({ indexedDB });
  const { script } = await backend.scripts.create({ title: "Speech", body: "Good morning.", language: "en" });
  const browser = new FakeBrowser({ noAvailabilityAPI: true, supportsAudioTrack: false });
  const session = await backend.createRehearsalSession(script.id, TakeMode.fullRun, { platform: browser.platform });
  await session.start();
  expect(session.needsSpeechConsent).toBe(true);
  expect(browser.streams).toHaveLength(0);
  expect(browser.recognitions).toHaveLength(0);
  expect(await backend.speechConsent()).toBe("notAsked");
  await backend.setSpeechConsent("allowed");
  await session.start();
  expect(session.phase).toBe("listening");
  expect(session.needsSpeechConsent).toBe(false);
  expect(browser.recognition.processLocally).toBe(false);
  await session.finish();
  const reopened = await open({ indexedDB });
  expect(await reopened.speechConsent()).toBe("allowed");
  expect(await (await open()).speechConsent()).toBe("notAsked");
  expect(await reopened.database.withContext(["setting"], "readonly", context => context.all("setting"))).toEqual([]);
  await reopened.setSpeechConsent("onDeviceOnly");
  const denied = await reopened.createRehearsalSession(script.id, TakeMode.fullRun, { platform: browser.platform });
  await denied.start();
  expect(denied.needsSpeechConsent).toBe(false);
  expect(denied.errorMessage).toMatch(/cannot recognise/);
  expect(browser.recognitions).toHaveLength(1);
});

test("demo rehearsal persists an isolated take, report and mastery on IndexedDB", async () => {
  fakeTime();
  const indexedDB = new IDBFactory();
  const backend = await open({ indexedDB });
  const { script } = await backend.scripts.create({
    title: "Rehearsal test", body: "Good morning judges. We practise our speech.", language: "en", strictness: "verbatim",
  });
  backend.setDemoMode(true);
  const rehearsal = await backend.createRehearsalSession(script.id, TakeMode.fullRun);
  await rehearsal.start();
  expect(rehearsal.phase).toBe("listening");
  await vi.advanceTimersByTimeAsync(5000);
  const result = await rehearsal.finish();
  expect(rehearsal.phase).toBe("finished");
  expect(result.take.statuses).toHaveLength(new ScriptDocument(script).tokens.length);
  expect(result.take.statuses.every(TokenStatus.isSaid)).toBe(true);
  expect(result.report.accuracy).toBe(1);
  expect(result.recordingSegments).toEqual([]);
  expect(result.take.duration).toBeCloseTo(5);
  vi.useRealTimers();
  const saved = await backend.saveRehearsal(result);
  expect(saved.hasAudio).toBe(false);
  const reopened = await open({ indexedDB });
  expect(await reopened.takeLibrary(true).takes.takes(script.id)).toEqual([saved]);
  expect((await reopened.takeLibrary(true).takes.detail(saved.id))?.heardWords.map((word) => word.text)).toEqual(new ScriptDocument(script).tokens.map((token) => token.text));
  expect(await reopened.takeLibrary(true).takes.report(saved.id)).toEqual(result.report);
  expect(await reopened.takeLibrary(true).scripts.mastery(script.id)).toEqual(result.mastery);
  expect(await reopened.takeLibrary(true).takes.localAudio(saved.id)).toBeUndefined();
});

test("Blackout hides every word, grades manual peeks and persists one take without changing fade settings", async () => {
  fakeTime();
  const indexedDB = new IDBFactory();
  const backend = await open({ indexedDB });
  const { script } = await backend.scripts.create({
    title: "Blackout", body: "Good morning judges.", language: "en", strictness: "verbatim",
  });
  const fade = FadeSettings.make({ style: "keyWordsLast", keepSentenceStarts: true, onMiss: "stepBack" });
  await backend.scripts.setFadeSettings(fade, script.id);
  // Disabling automatic hints must not disable explicit peeks.
  const hints = HintSettings.make({ enabled: false });
  await backend.scripts.setHintSettings(hints, script.id);
  const ordinary = await backend.createRehearsalSession(script.id, TakeMode.fullRun, { demo: true, blackout: false });
  expect(ordinary.tokens.map(token => token.visibility)).toEqual(["shown", "shown", "shown"]);
  const rehearsal = await backend.createRehearsalSession(script.id, TakeMode.fullRun, { demo: true, blackout: true });
  expect(rehearsal.tokens.map(token => token.visibility)).toEqual(["hidden", "hidden", "hidden"]);
  await rehearsal.start();
  rehearsal.requestHint();
  expect(rehearsal.activeHint).toMatchObject({ tokenIndex: 0, level: HintLevel.initial, manual: true });
  rehearsal.requestHint();
  expect(rehearsal.activeHint).toMatchObject({ tokenIndex: 0, level: HintLevel.full, manual: true });
  rehearsal.requestHint(); // No third hint for the same word.
  await vi.advanceTimersByTimeAsync(400);
  expect(rehearsal.liveCursor).toBe(1);
  rehearsal.requestHint();
  expect(rehearsal.activeHint).toMatchObject({ tokenIndex: 1, level: HintLevel.initial, manual: true });
  await vi.advanceTimersByTimeAsync(2000);
  const result = await rehearsal.finish();
  expect(result.take.visibility).toEqual(["hidden", "hidden", "hidden"]);
  expect(result.take.outcomes).toEqual(["hintedFull", "hintedInitial", "clean"]);
  expect(result.take.hints.map(({ tokenIndex, level, manual }) => ({ tokenIndex, level, manual }))).toEqual([
    { tokenIndex: 0, level: HintLevel.initial, manual: true },
    { tokenIndex: 0, level: HintLevel.full, manual: true },
    { tokenIndex: 1, level: HintLevel.initial, manual: true },
  ]);
  expect(result.report).toMatchObject({ fromMemory: 2 / 3, accuracy: 1, reached: 1, hintsUsed: 3 });
  vi.useRealTimers();
  const saved = await backend.saveRehearsal(result);
  await backend.saveRehearsal(result);
  const reopened = await open({ indexedDB });
  expect(await reopened.takeLibrary(true).takes.takes(script.id)).toEqual([saved]);
  expect(await reopened.takeLibrary(true).takes.detail(saved.id)).toMatchObject({
    mode: TakeMode.fullRun, visibility: result.take.visibility, outcomes: result.take.outcomes, hints: result.take.hints,
  });
  expect(await reopened.takeLibrary(true).takes.report(saved.id)).toEqual(result.report);
  expect(await reopened.scripts.fadeSettings(script.id)).toEqual(fade);
  expect(await reopened.scripts.hintSettings(script.id)).toEqual(hints);
  expect((await reopened.takeLibrary(true).scripts.mastery(script.id))?.rounds).toBe(1);
});

test.each([
  ["en", "Good morning judges.", "verbatim"],
  ["en", "Good morning judges.", "meaning"],
  ["ms", "Selamat pagi semua.", "verbatim"],
  ["ms", "Selamat pagi semua.", "meaning"],
  ["zh", "大家早上好。", "verbatim"],
  ["zh", "大家早上好。", "meaning"],
] as const)("Blackout hides fresh %s words (%s, %s) without changing ordinary rehearsals", async (language, body, strictness) => {
  fakeTime();
  const backend = await open();
  const { script } = await backend.scripts.create({ title: "Blackout", body, language, strictness });
  const ordinary = await backend.createRehearsalSession(script.id, TakeMode.fullRun, { demo: true });
  expect(ordinary.tokens.length).toBeGreaterThan(0);
  expect(ordinary.tokens.every(token => token.visibility === "shown")).toBe(true);
  const blackout = await backend.createRehearsalSession(script.id, TakeMode.fullRun, { demo: true, blackout: true });
  expect(blackout.tokens.map(token => token.visibility)).toEqual(ordinary.tokens.map(() => "hidden"));
  await blackout.start();
  await vi.advanceTimersByTimeAsync(5000);
  const result = await blackout.finish();
  expect(result.take.hints).toEqual([]);
  expect(result.report.fromMemory).toBe(1);
  expect(result.report.accuracy).toBe(1);
});

test("rehearsal journal is acknowledged only after audio is saved or explicitly discarded", async () => {
  const indexedDB = new IDBFactory();
  const backend = await open({ indexedDB });
  const journal = new RecordingJournal(indexedDB);
  const { script } = await backend.scripts.create({title:"Speech",body:"Good morning.",language:"en"});
  const session = await backend.createRehearsalSession(script.id, TakeMode.fullRun, {platform:new FakeBrowser().platform});
  const result = await session.finish();
  const audio = new Blob(["synthetic audio"], {type:"audio/wav"});
  await journal.finalizePart({takeID:result.take.id,scriptID:script.id,startedAt:result.take.startedAt,stretch:0},0,audio);
  const recorded = {...result,recordingSegments:[audio]};
  const failSave = vi.spyOn(backend.takes,"save").mockRejectedValueOnce(new Error("simulated write failure"));
  try {
    await expect(backend.saveRehearsal(recorded)).rejects.toThrow("simulated write failure");
    expect((await journal.recover()).map(r=>r.takeID)).toEqual([result.take.id]);
    expect(await backend.takes.detail(result.take.id)).toBeUndefined();
    const saved = await backend.saveRehearsal(recorded);
    expect(saved.hasAudio).toBe(true);
    expect(await backend.takes.localAudio(saved.id)).toBeDefined();
    expect(await journal.recover()).toEqual([]);
  } finally { failSave.mockRestore(); }

  const incomplete = await (await backend.createRehearsalSession(script.id, TakeMode.fullRun, {platform:new FakeBrowser().platform})).finish();
  await journal.checkpoint({takeID:incomplete.take.id,scriptID:script.id,startedAt:incomplete.take.startedAt,stretch:0},0,0,audio);
  expect((await backend.saveRehearsal(incomplete)).hasAudio).toBe(false);
  expect((await journal.recover()).map(r=>r.takeID)).toEqual([incomplete.take.id]);
  await backend.saveRehearsal(incomplete,{discardAudio:true});
  expect(await journal.recover()).toEqual([]);
});

test("judge answer factory listens in demo mode and stores the resulting exchange", async () => {
  fakeTime();
  const backend = await open();
  const { script } = await backend.scripts.create({ title: "Judge practice", body: "Good morning.", language: "en" });
  backend.setDemoMode(true);
  const session = backend.createAnswerSession(script);
  await session.start();
  await vi.advanceTimersByTimeAsync(2000);
  const answer = await session.finish();
  expect(answer.text).toBe("Good morning");
  expect(answer.duration).toBeCloseTo(0.8);
  expect(session.phase).toBe("finished");
  const question = JudgeQuestion.make("What is your idea?");
  const judge = backend.createJudge();
  const exchange = JudgeExchange.make({ question });
  const round = JudgeSession.make({ scriptID: script.id, difficulty: "standard", exchanges: [exchange] });
  await backend.judges.save(round);
  exchange.answer = answer;
  await backend.judges.save(round);
  expect((await backend.judges.sessions(script.id))[0]?.exchanges[0]?.answer).toEqual(answer);
  // An empty answer is assessed locally, without an AI request.
  const { feedback } = await judge.assess({ text: "", duration: 0, fillerCount: 0 }, question, script, "standard", []);
  expect(feedback.coverage).toBe("missing");
});

test("coach factory reads the current stored script through its toolbox", async () => {
  let calls = 0;
  let toolReceivedScript = false;
  const fetch: typeof globalThis.fetch = async (_input, init) => {
    calls++;
    if (calls === 2 && typeof init?.body === "string") {
      const parsed: unknown = JSON.parse(init.body);
      if (typeof parsed === "object" && parsed !== null && "messages" in parsed && Array.isArray(parsed.messages)) {
        const messages: unknown[] = parsed.messages;
        toolReceivedScript = messages.some((message) => typeof message === "object" && message !== null
          && "role" in message && message.role === "tool" && "content" in message
          && typeof message.content === "string" && message.content.includes("Updated speech"));
      }
    }
    const delta = calls === 1
      ? { tool_calls: [{ index: 0, id: "call_1", function: { name: "get_script", arguments: "{}" } }] }
      : { content: "OK" };
    const data = JSON.stringify({ id: "gen-1", choices: [{ index: 0, delta, finish_reason: calls === 1 ? "tool_calls" : "stop" }] });
    return new Response(`data: ${data}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
  };
  vi.stubGlobal("localStorage", { getItem: (key: string) => key === "dgn.allowedProviders" ? '["openRouter"]' : null });
  const backend = await open({ fetch });
  const { script } = await backend.scripts.create({ title: "Coach test", body: "Original speech.", language: "en" });
  const thread = await backend.chat.createThread(script.id, "Practice");
  await backend.setSecret("openRouter", "synthetic-coach-credential");
  const agent = backend.createCoachAgent(script, thread.id);
  await backend.scripts.update(script.id, { body: "Updated speech." });
  const events = await collect(agent.send("Read my speech.", [], {
    scriptID: script.id, title: script.title, language: script.language, strictness: script.strictness,
  }));
  expect(toolReceivedScript).toBe(true);
  expect(events.some((event) => event.kind === "toolFinished" && !event.isError && event.name === "get_script")).toBe(true);
  expect(events.at(-1)?.kind).toBe("finished");
  expect(calls).toBe(2);
});

test("a device with no Claude key uses the app's Claude through its proxy, and its own key goes straight to Anthropic", async () => {
  vi.stubEnv("VITE_CLAUDE_PROXY", "/api/claude");
  try {
    const sent: { url: string; key: string | null }[] = [];
    const fetch: typeof globalThis.fetch = async (input, init) => {
      sent.push({ url: String(input), key: new Headers(init?.headers).get("x-api-key") });
      return new Response([
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "OK" } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn" } },
        { type: "message_stop" },
      ].map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
    };
    vi.stubGlobal("localStorage", { getItem: (key: string) => key === "dgn.allowedProviders" ? '["claude"]' : null });
    const backend = await open({ fetch });
    const history = [ChatMessage.make({ role: "user", parts: [{ kind: "text", text: "Hello" }] })];
    await collect(backend.router.respond("System", history, [], noTools));
    expect(sent).toEqual([{ url: "/api/claude", key: null }]);
    expect(await backend.secrets.readSecret("claude")).toBeUndefined();
    await backend.setSecret("claude", "own-test-credential");
    await collect(backend.router.respond("System", history, [], noTools));
    expect(sent[1]).toEqual({ url: "https://api.anthropic.com/v1/messages", key: "own-test-credential" });
  } finally { vi.unstubAllEnvs(); }
});

test("a device with a key of its own never falls back to the app's Claude when that key's usage runs out", async () => {
  vi.stubEnv("VITE_CLAUDE_PROXY", "/api/claude");
  try {
    const urls: string[] = [];
    const fetch: typeof globalThis.fetch = async input => {
      urls.push(String(input));
      return new Response(JSON.stringify({ error: { code: 402, message: "Insufficient credits" } }), { status: 402, headers: { "content-type": "application/json" } });
    };
    vi.stubGlobal("localStorage", { getItem: (key: string) => key === "dgn.allowedProviders" ? '["openRouter","claude"]' : null });
    const backend = await open({ fetch });
    await backend.setSecret("openRouter", "own-openrouter-credential");
    const history = [ChatMessage.make({ role: "user", parts: [{ kind: "text", text: "Hello" }] })];
    await collect(backend.router.respond("System", history, [], noTools)).catch(() => undefined);
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.filter(url => url === "/api/claude")).toEqual([]);
  } finally { vi.unstubAllEnvs(); }
});

test("provider router rebuilds on both settings and key changes, and uses only device credentials", async () => {
  const syntheticKey = "synthetic-test-credential";
  let authenticated = false;
  let model: unknown;
  let calls = 0;
  const fetch: typeof globalThis.fetch = async (_input, init) => {
    calls++;
    authenticated = new Headers(init?.headers).get("authorization") === `Bearer ${syntheticKey}`;
    if (typeof init?.body === "string") {
      const body: unknown = JSON.parse(init.body);
      if (typeof body === "object" && body !== null && "model" in body) model = body.model;
    }
    return new Response('data: {"id":"gen-1","choices":[{"index":0,"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', {
      headers: { "content-type": "text/event-stream" },
    });
  };
  vi.stubGlobal("localStorage", { getItem: (key: string) => key === "dgn.allowedProviders" ? '["openRouter"]' : null });
  const backend = await open({ fetch });
  const first = backend.router;
  await backend.settings.update((settings) => {
    settings.ai.providers = ["openRouter"];
    settings.ai.openRouterModel = "test/model";
  });
  expect(backend.router).not.toBe(first);
  const beforeKey = backend.router;
  const history = [ChatMessage.make({ role: "user", parts: [{ kind: "text", text: "Hello" }] })];
  const respond = (): Promise<RouterEvent[]> => collect(backend.router.respond("System", history, [], noTools));
  await expect(respond()).rejects.toMatchObject({ reason: { kind: "missingKey" } });
  expect(calls).toBe(0);
  await backend.setSecret("openRouter", syntheticKey);
  expect(backend.router).not.toBe(beforeKey);
  expect((await backend.secrets.readSecret("openRouter")) === syntheticKey).toBe(true);
  const item = new SecretItem(backend.database, DeviceSecretStore.defaultService, "openRouter");
  const bytes = await item.read();
  expect(bytes !== undefined && new TextDecoder().decode(bytes) === syntheticKey).toBe(true);
  const settingsRecords = await backend.database.withContext(["setting"], "readonly", (context) => context.all("setting"));
  expect(settingsRecords.some((record) => new TextDecoder().decode(record.valueData).includes(syntheticKey))).toBe(false);
  const events = await respond();
  expect(events.some((event) => event.kind === "provider" && event.event.kind === "textDelta" && event.event.text === "OK")).toBe(true);
  expect(authenticated).toBe(true);
  expect(model).toBe("test/model");
  const beforeDelete = backend.router;
  backend.secrets.setSecret(undefined, "openRouter");
  await backend.secrets.flush();
  expect(backend.router).not.toBe(beforeDelete);
  expect(await item.read()).toBeUndefined();
  await expect(respond()).rejects.toMatchObject({ reason: { kind: "missingKey" } });
  expect(calls).toBe(1);
});

test("demo playback scales event and word times, preserves arrival order and ends once", async () => {
  fakeTime();
  const source = DemoSpeechSource.fromRecording({ events: [
    { kind: "volatile", at: 2, words: [{ text: "Hello" }] },
    { kind: "final", at: 1.5, words: [{ text: "Hello", start: 1, end: 1.5 }] },
    { kind: "ended", at: 4 },
  ] }, { speed: 2 });
  const seen: TranscriptEvent[] = [];
  const stream = await source.start(request);
  const done = (async () => { for await (const event of stream) seen.push(event); })();
  await vi.advanceTimersByTimeAsync(999);
  expect(seen).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(seen).toEqual([
    { kind: "volatile", at: 1, words: [HeardWord.make("Hello")] },
    { kind: "final", at: 0.75, words: [HeardWord.make("Hello", 0.5, 0.75)] },
  ]);
  await vi.advanceTimersByTimeAsync(1000);
  await done;
  await source.stop();
  expect(seen.at(-1)).toEqual({ kind: "ended", at: 2 });
  expect(seen.filter((event) => event.kind === "ended")).toHaveLength(1);
  expect(vi.getTimerCount()).toBe(0);
});

test("stopping cancels pending events and resuming continues the same transcript", async () => {
  fakeTime();
  const source = new DemoSpeechSource([
    { kind: "final", at: 1, words: [HeardWord.make("first", 0, 1)] },
    { kind: "final", at: 3, words: [HeardWord.make("second", 2, 3)] },
    { kind: "ended", at: 4 },
  ]);
  const first = collect(await source.start(request));
  await vi.advanceTimersByTimeAsync(1500);
  await source.stop();
  expect(await first).toEqual([
    { kind: "final", at: 1, words: [HeardWord.make("first", 0, 1)] },
    { kind: "ended", at: 1.5 },
  ]);
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(30000);
  const resumed = collect(await source.start(request));
  await vi.advanceTimersByTimeAsync(2500);
  expect(await resumed).toEqual([
    { kind: "final", at: 1.5, words: [HeardWord.make("second", 0.5, 1.5)] },
    { kind: "ended", at: 2.5 },
  ]);
  expect(vi.getTimerCount()).toBe(0);
});

test("consumer cancellation clears scheduled playback", async () => {
  fakeTime();
  const source = new DemoSpeechSource([{ kind: "final", at: 10, words: [HeardWord.make("late")] }]);
  const iterator = (await source.start(request))[Symbol.asyncIterator]();
  expect(vi.getTimerCount()).toBe(1);
  await iterator.return?.();
  expect(vi.getTimerCount()).toBe(0);
  await source.stop();
});

test("the actual recorded tracking fixture can be replayed without a microphone", async () => {
  fakeTime();
  const fixture: unknown = JSON.parse(fixtureText);
  if (typeof fixture !== "object" || fixture === null || !("events" in fixture) || !Array.isArray(fixture.events)) {
    throw new Error("Invalid tracking fixture.");
  }
  const events: unknown[] = fixture.events;
  const source = DemoSpeechSource.fromRecording({ events }, { speed: 20 });
  const result = collect(await source.start(request));
  await vi.advanceTimersByTimeAsync(3000);
  const replayed = await result;
  expect(replayed).toHaveLength(events.length);
  expect(replayed.at(-1)?.kind).toBe("ended");
  expect(replayed.some((event) => event.kind === "final")).toBe(true);
});

test("generated speech uses spoken tokens and supports multilingual slips", () => {
  for (const language of ["en", "ms", "zh"] as const) {
    const body = language === "zh" ? "早上好。谢谢大家。" : language === "ms" ? "Selamat pagi. Terima kasih." : "Good morning. Thank you.";
    const script = Script.make({ title: "Example", body: `# Heading\n${body} (silent cue)`, language });
    const document = new ScriptDocument(script);
    const first = document.tokens[0];
    if (!first) throw new Error("Missing test token");
    const clean = buildDemoTranscript(script);
    const finalWords = (events: TranscriptEvent[]) => events.flatMap((event) => event.kind === "final" ? event.words.map((word) => word.text) : []);
    expect(finalWords(clean)).toEqual(document.tokens.map((token) => token.text));
    const slips = buildDemoTranscript(script, {
      skipSentence: 1, swapWord: { index: first.index, replacement: "replacement" }, filler: { beforeToken: first.index },
    });
    expect(finalWords(slips)).toEqual([
      language === "zh" ? "嗯" : language === "ms" ? "erm" : "um",
      ...document.tokens.filter((token) => token.sentence !== 1).map((token) => token.index === first.index ? "replacement" : token.text),
    ]);
  }
});

test("documents group scripts as tabs, and standalone scripts are one-tab documents", async () => {
  const backend = await open();
  const legacy = await backend.scripts.create({ title: "Old speech", body: "Hello judges.", language: "en" });
  const created = await backend.documents.create({ title: "Science fair pitch", body: "Good morning.", language: "en" });
  expect(created.tabs.map((t) => t.script.title)).toEqual(["Tab 1"]);
  const second = await backend.documents.addTab(created.id, { title: "Q&A answers" });
  await backend.documents.renameTab(created.tabs[0]!.script.id, "Main pitch");
  expect((await backend.documents.list()).map((d) => [d.title, d.tabs.map((t) => t.script.title)])).toEqual([
    ["Old speech", ["Old speech"]], ["Science fair pitch", ["Main pitch", "Q&A answers"]],
  ]);

  await backend.documents.reorderTabs(created.id, [second.script.id, created.tabs[0]!.script.id]);
  expect((await backend.documents.document(created.id))?.tabs.map((t) => t.script.title)).toEqual(["Q&A answers", "Main pitch"]);
  await backend.documents.addTab(legacy.script.id, { title: "Notes" });
  expect((await backend.documents.document(legacy.script.id))?.tabs.map((t) => t.script.title)).toEqual(["Old speech", "Notes"]);

  await backend.documents.deleteTab(second.script.id);
  expect((await backend.documents.document(created.id))?.tabs).toHaveLength(1);
  await backend.documents.restoreTab(second.script.id);
  await backend.documents.deleteDocument(created.id);
  expect((await backend.documents.list()).map((d) => d.id)).toEqual([legacy.script.id]);
  await backend.documents.restoreDocument(created.id);
  await backend.documents.reorderDocuments([created.id, legacy.script.id]);
  expect((await backend.documents.list()).map((d) => d.title)).toEqual(["Science fair pitch", "Old speech"]);
  const copy = await backend.documents.duplicate(created.id);
  expect(copy.tabs.map((t) => t.script.body)).toEqual((await backend.documents.document(created.id))!.tabs.map((t) => t.script.body));
});

test("in Blackout a hint appears by itself only when asked for; peeking always works", async () => {
  const { ManualSessionClock } = await import("../../src/Rehearsal/index.ts");
  const backend = await open({ indexedDB: new IDBFactory(), clock: new ManualSessionClock() });
  const { script } = await backend.scripts.create({ title: "Blackout", body: "Good morning judges.", language: "en", strictness: "verbatim" });
  // A far-off demo word keeps the demo source open while the test drives the session's clock by hand.
  const later: TranscriptEvent[] = [{ kind: "final", at: 1000, words: [HeardWord.make("judges")] }];
  const run = async (autoHints: boolean | undefined) => {
    const session = await backend.createRehearsalSession(script.id, TakeMode.fullRun, { demo: true, blackout: true, demoEvents: later, ...(autoHints === undefined ? {} : { autoHints }) });
    await session.start();
    session.handle({ kind: "final", words: [HeardWord.make("Good", 0.5, 0.8)], at: 1 });
    session.tick(12);
    const automatic = session.activeHint;
    session.requestHint();
    const peek = session.activeHint;
    await session.finish();
    return { automatic, peek };
  };
  const quiet = await run(false);
  expect(quiet.automatic).toBeUndefined();
  expect(quiet.peek).toMatchObject({ tokenIndex: 1, manual: true });
  const helped = await run(true);
  expect(helped.automatic).toMatchObject({ tokenIndex: 1, manual: false });
});
