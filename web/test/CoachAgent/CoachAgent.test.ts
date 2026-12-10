import { describe, expect, test } from "vitest";
import { ScriptDocument } from "../../src/ScriptModel/index.ts";
import { ChatMessage, CoachAgent, CoachToolError, CoachTools, InMemoryCoachToolbox, JSONValue, ProviderError, ProviderRouter,
  type ChatPart, type CoachContext } from "../../src/CoachAgent/index.ts";
import { appended, collect, FakeProvider, reply, Sample, text, toolCall, toolResult, user } from "./TestSupport.ts";

const run = (provider: FakeProvider, history: ChatMessage[] = [], context: CoachContext = Sample.context, text = "Which part should I practise?") =>
  collect(new CoachAgent(new ProviderRouter([provider]), Sample.toolbox()).send(text, history, context));

describe("CoachAgentLoop", () => {
  test("calls tools then answers with append only history", async () => {
    const earlier = [user("Hello"), { ...reply("Hi! Ready to practise?"), provider: "claude" as const }];
    const provider = new FakeProvider("claude", (call) => call === 0 ? ChatMessage.make({ role: "assistant", parts: [
      text("Let me look."), toolCall("a", "get_trouble_spots", "{}"),
      toolCall("b", "suggest_drill", '{"start_sentence":3,"end_sentence":4,"reason":"These slip most."}'),
    ] }) : reply("Drill S3 and S4."));
    const { events, error } = await run(provider, earlier);
    expect(error).toBeUndefined();
    const messages = appended(events);
    expect(messages.map(({ role }) => role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(new Set(messages.map(({ id }) => id)).size).toBe(messages.length);
    expect(ChatMessage.text(messages[0]!)).toBe("Which part should I practise?");
    expect(ChatMessage.text(messages[3]!)).toBe("Drill S3 and S4.");
    const [first, second] = messages[2]!.parts;
    expect(first).toMatchObject({ kind: "toolResult", callID: "a", isError: false, content: expect.stringContaining("S4: went wrong in 2 of the last 2 takes") });
    expect(second).toMatchObject({ kind: "toolResult", callID: "b", isError: false });
    expect(provider.histories).toHaveLength(2);
    expect(provider.histories[0]).toEqual([...earlier, ...messages.slice(0, 1)]);
    expect(provider.histories[1]).toEqual([...earlier, ...messages.slice(0, 3)]);
    expect(events).toContainEqual({ kind: "drillSuggested", sentences: { lowerBound: 2, upperBound: 4 }, reason: "These slip most." });
    expect(events).toContainEqual({ kind: "toolStarted", name: "get_trouble_spots" });
    expect(events).toContainEqual({ kind: "toolFinished", name: "suggest_drill", isError: false });
    expect(events.at(-1)).toEqual({ kind: "finished" });
  });

  test("proposals are emitted and bad ones explained", async () => {
    const provider = new FakeProvider("claude", (call) => call === 0 ? ChatMessage.make({ role: "assistant", parts: [
      toolCall("good", "propose_script_edit", '{"original":"Small habits change big numbers.","replacement":"Small habits add up.","reason":"Shorter to remember."}'),
      toolCall("missing", "propose_script_edit", '{"original":"Not in the script","replacement":"x","reason":"y"}'),
      toolCall("broken", "search_script", '{"query": "bot'),
      toolCall("extra", "search_script", '{"query":"bottle","limit":2}'),
    ] }) : reply("Done."));
    const { events } = await run(provider);
    const proposals = events.flatMap((event) => event.kind === "proposal" ? [event.proposal] : []);
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({ original: "Small habits change big numbers.", scriptID: Sample.scriptID, status: "pending" });
    const results = appended(events)[2]!.parts.filter((part): part is Extract<ChatPart, { kind: "toolResult" }> => part.kind === "toolResult");
    expect(results.map(({ isError }) => isError)).toEqual([false, true, true, true]);
    expect(results[1]?.content).toContain("isn't in the script");
    expect(results[2]?.content).toBe(String.raw`{"INVALID_JSON":"{\"query\": \"bot"}`);
    expect(results[3]?.content).toContain("Unexpected field `limit`");
  });

  test("stops after eight rounds", async () => {
    const provider = new FakeProvider("claude", (call) => ChatMessage.make({ role: "assistant", parts: [toolCall(`c${call}`, "get_script", "{}")] }));
    const { events, error } = await run(provider);
    expect(error).toBeUndefined();
    expect(provider.calls).toBe(CoachAgent.maxRounds);
    expect(appended(events)).toHaveLength(1 + 2 * CoachAgent.maxRounds);
    expect(events.at(-1)).toEqual({ kind: "finished" });
  });

  test("tool results in the reply are not run twice", async () => {
    const provider = new FakeProvider("gemini", async (_call, _history, executor) => {
      const result = await executor.execute("get_script", "{}");
      return ChatMessage.make({ role: "assistant", parts: [
        toolCall("x", "get_script", "{}"), toolResult("x", "get_script", result.content, result.isError), text("Your script has 6 sentences."),
      ] });
    });
    const { events } = await run(provider);
    expect(provider.calls).toBe(1);
    expect(appended(events).map(({ role }) => role)).toEqual(["user", "assistant"]);
    expect(events.filter((event) => event.kind === "toolStarted" && event.name === "get_script")).toHaveLength(1);
  });

  test("context is sent once and notes every time", async () => {
    const provider = new FakeProvider("claude");
    const first = appended((await run(provider)).events);
    expect(first[0]?.parts).toHaveLength(2);
    expect(ChatMessage.modelText(first[0]!)).toMatch(/^\[App context\] Script: “Refill, Don't Landfill” · English · word for word/);
    expect(ChatMessage.text(first[0]!)).toBe("Which part should I practise?");
    expect(first[0]?.parts[0]?.kind).toBe("context");
    const second = appended((await run(provider, first)).events);
    expect(second[0]?.parts).toEqual([text("Which part should I practise?")]);
    const noted = { ...Sample.context, note: "The student just finished a rehearsal." };
    const third = appended((await run(provider, [...first, ...second], noted)).events);
    expect(ChatMessage.modelText(third[0]!)).toContain("Note: The student just finished a rehearsal.");
    expect(ChatMessage.text(third[0]!)).toBe("Which part should I practise?");
    const renamed = { ...Sample.context, strictness: "meaning" } as const;
    const fourth = appended((await run(provider, [...first, ...second, ...third], renamed)).events);
    expect(fourth[0]?.parts).toHaveLength(2);
  });

  test("unfinished tool calls are answered first", async () => {
    const history = [user("Quiz me"), ChatMessage.make({ role: "assistant", parts: [toolCall("late", "get_script", "{}")], provider: "claude" })];
    const messages = appended((await run(new FakeProvider("claude"), history)).events);
    expect(messages).toHaveLength(3);
    expect(messages[0]?.parts).toEqual([toolResult("late", "get_script", "Not run: the conversation moved on.", true)]);
    expect(messages[1]?.role).toBe("user");
  });

  test("provider change is passed on", async () => {
    const agent = new CoachAgent(new ProviderRouter([
      new FakeProvider("claude", () => { throw new ProviderError({ kind: "usageExhausted", message: "Out" }); }), new FakeProvider("gemini"),
    ]), Sample.toolbox());
    const { events } = await collect(agent.send("Hi", [], Sample.context));
    expect(events).toContainEqual({ kind: "providerChanged", provider: "gemini", reason: "Claude usage has run out." });
  });

  test("errors end the stream after the user message", async () => {
    const { events, error } = await run(new FakeProvider("claude", () => { throw new ProviderError({ kind: "invalidKey" }); }));
    expect(error).toMatchObject({ reason: { kind: "invalidKey" } });
    expect(appended(events).map(({ role }) => role)).toEqual(["user"]);
  });
});

describe("Toolbox", () => {
  const toolbox = Sample.toolbox();
  test("script is numbered", async () => {
    const script = await toolbox.script();
    expect(script).toMatch(/^“Refill, Don't Landfill” · English · word for word/);
    expect(script).toContain("## 2. The idea\nP2\nS3 We built a refill station that tracks every bottle saved.");
    expect(await toolbox.script("close")).toContain("S6 Thank you.");
    await expect(toolbox.script("Middle")).rejects.toBeInstanceOf(CoachToolError);
  });
  test("search", async () => {
    expect(await toolbox.searchScript("BOTTLES")).toBe(`S2 (P1): Every day, our school throws away two hundred plastic bottles.
S4 (P2): In one month, we saved four thousand bottles.`);
    expect(await toolbox.searchScript("sharks")).toBe("No sentences contain “sharks”.");
  });
  test("history and details", async () => {
    const history = await toolbox.rehearsalHistory(10);
    expect(history.split("\n")[0]).toMatch(/^Take t2/);
    expect(history).toContain("70% from memory · 88% accurate · 0:31 · 120 words/min · 1 restart · 2 hints");
    const details = await toolbox.takeDetails("t1");
    expect(details).toContain("P2: 78% accurate");
    expect(details).toContain("Missed words: refill, four");
  });
  test("duration uses measured pace", async () => {
    expect(await toolbox.estimateDuration()).toMatch(/^At 130 words per minute \(your recent average\):/);
    expect(await Sample.toolbox([]).estimateDuration("1")).toContain("(a typical speaking pace)");
    const mandarin = InMemoryCoachToolbox.make({ title: "演讲", document: new ScriptDocument("我们每天都扔掉很多塑料瓶。", "zh") });
    expect(await mandarin.estimateDuration()).toMatch(/^At 250 characters per minute/);
  });
  test("proposals must match once", async () => {
    await expect(toolbox.proposeScriptEdit("bottles", "cups", "r")).rejects.toBeInstanceOf(CoachToolError);
    await expect(toolbox.proposeScriptEdit("a".repeat(500), "b", "r")).rejects.toBeInstanceOf(CoachToolError);
    expect((await toolbox.proposeScriptEdit("Thank you.", "Thank you, everyone.", "Warmer.")).status).toBe("pending");
  });
  test("schemas are strict", () => {
    for (const spec of CoachTools.specs) {
      expect(JSONValue.subscript(spec.inputSchema, "type")).toBe("object");
      expect(JSONValue.subscript(spec.inputSchema, "additionalProperties")).toBe(false);
      expect(JSONValue.array(JSONValue.subscript(spec.inputSchema, "required"))).toBeDefined();
    }
  });
});
