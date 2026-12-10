import { expect, test } from "vitest";
import { Script, ScriptDocument } from "../../src/ScriptModel/index.ts";
import { decodeJSONBytes, encodeJSONBytes } from "../../src/Support/JSONCoding.ts";
import { ChatMessage, ChatPart, ClaudeProvider, CoachAgent, CoachContext, GeminiProvider, InMemoryCoachToolbox, JSONValue, Judge, JudgeAnswer, JudgeQuestion, JudgeFeedback, JudgeExchange, ProviderRouter } from "../../src/CoachAgent/index.ts";
import { CloudTransport } from "../../src/CoachAgent/CloudTransport.ts";
import { CoachToolRunner } from "../../src/CoachAgent/CoachTools.ts";
import { GeminiStreamDecoder } from "../../src/CoachAgent/GeminiProvider.ts";
import { OpenRouterStreamDecoder } from "../../src/CoachAgent/OpenRouterProvider.ts";
import { SSEParser } from "../../src/CoachAgent/SSE.ts";
import { collect, FakeProvider, NoTools, Sample, SleepRecorder, Stub, stubKey, toolCall, toolResult, user } from "./TestSupport.ts";

const toolbox = (body: string) => InMemoryCoachToolbox.make({ title: "Test", document: new ScriptDocument(body, "en") });

test.each([
  ["Claude BOM", ClaudeProvider, '\uFEFF{"error":{"message":"daily cap","details":{"error_code":"enforced_spend_limit_reached"}}}'],
  ["Claude trailing comma", ClaudeProvider, '{"error":{"message":"daily cap","details":{"error_code":"enforced_spend_limit_reached"},}}'],
  ["Gemini BOM", GeminiProvider, '\uFEFF{"error":{"code":"quota_exceeded","message":"daily cap"}}'],
  ["Gemini trailing comma", GeminiProvider, '{"error":{"code":"quota_exceeded","message":"daily cap",}}'],
] as const)("%s exhaustion falls back without retry", async (_name, factory, body) => {
  const stub = new Stub([{status: 429, body}]);
  const sleep = new SleepRecorder();
  const provider = factory.make({apiKey: stubKey, fetch: stub.fetch, endpoint: stub.endpoint, retry: sleep.policy});
  const fallback = new FakeProvider("openRouter");
  const result = await collect(new ProviderRouter([provider, fallback]).respond("S", [user("Hi")], [], NoTools));
  expect(stub.requests).toHaveLength(1);
  expect(sleep.recorded).toEqual([]);
  expect(result.error).toBeUndefined();
  expect(fallback.calls).toBe(1);
});

test("tool arguments accept a trailing comma", async () => {
  const runner = CoachToolRunner.make(toolbox("Hello."), () => {});
  expect(await runner.execute("search_script", '{"query":"hello",}')).toEqual({content: "S1 (P1): Hello.", isError: false});
});
test("tool arguments keep the first duplicate key", async () => {
  const runner = CoachToolRunner.make(toolbox("First. Second."), () => {});
  expect(await runner.execute("search_script", '{"query":"first","query":"second"}')).toEqual({content: "S1 (P1): First.", isError: false});
});
test("JSON rejects nonzero underflow", () => {
  expect(() => JSONValue.parse('{"x":1e-400}')).toThrow();
  expect(JSONValue.parse('{"x":0e-400}')).toEqual({x:0});
});
test("tool arguments reject unpaired surrogates", async () => {
  expect(() => JSONValue.parse('{"x":"\\ud800"}')).toThrow();
  const runner = CoachToolRunner.make(toolbox("Hello."), () => {});
  expect((await runner.execute("search_script", '{"query":"\\ud800"}')).isError).toBe(true);
  expect(JSONValue.parse('"\\ud83d\\ude00"')).toBe("😀");
});
test("the JSON decoder skips duplicate values but still checks their syntax", () => {
  expect(JSONValue.parse('{"x":1,"x":1e-400}')).toEqual({x:1});
  expect(JSONValue.parse('{"x":1,"x":"\\ud800"}')).toEqual({x:1});
  expect(() => JSONValue.parse('{"x":1,"x":[]} garbage')).toThrow();
});
test("OpenRouter accepts completed lenient JSON at length limit", () => {
  const decoder = new OpenRouterStreamDecoder();
  decoder.handle({data: JSON.stringify({choices:[{delta:{tool_calls:[{index:0,id:"c",function:{name:"search_script",arguments:'{"query":"hello",}'}}]},finish_reason:"length"}]})});
  expect(decoder.finish()).toEqual([toolCall("c","search_script",'{"query":"hello",}')]);
});

test.each([["👩‍💻.", "👩"], ["✈️.", "✈"], ["किताब.", "क"]])("proposal cannot split %s at %s", async (body, original) => {
  await expect(toolbox(body).proposeScriptEdit(original,"Student","Reason")).rejects.toThrow("isn't in the script");
  await expect(toolbox("Cafe\u0301 grows.").proposeScriptEdit("Café","Tea","Reason")).resolves.toMatchObject({original:"Café"});
  await expect(toolbox("Café. Cafe\u0301.").proposeScriptEdit("Café","Tea","Reason")).rejects.toThrow("2 times");
});
test.each([["ß.", "s"], ["👩‍💻.", "👩"], ["किताब.", "कतब"], ["किताब.", "क"], ["abc.", "\u0301"]])("search does not match %s with %s", async (body, query) => {
  expect(await toolbox(body).searchScript(query)).toBe('No sentences contain “'+query+'”.');
});
test("section search shares boundary-aware matching", async () => {
  await expect(toolbox("# Straße\nHello.").script("sse")).resolves.toContain("Straße");
  await expect(toolbox("# ß\nHello.").script("s")).rejects.toThrow("no section");
  expect(await toolbox("Straße.").searchScript("STRASSE")).toContain("S1");
  expect(await toolbox("σ.").searchScript("ς")).toContain("S1");
  expect(await toolbox("ı.").searchScript("I")).not.toContain("S1");
});
test("search preserves width and matches attached variation selectors", async () => {
  expect(await toolbox("Ａ.").searchScript("a")).not.toContain("S1");
  expect(await toolbox("Ａ.").searchScript("ａ")).toContain("S1");
  expect(await toolbox("ｶﾞ.").searchScript("ガ")).not.toContain("S1");
  expect(await toolbox("Fly ✈️.").searchScript("✈")).toContain("S1");
  expect(await toolbox("Café.").searchScript("CAFE")).toContain("S1");
});
test("search cannot match part of an emoji inside a sentence", async () => {
  expect(await toolbox("Work 👩‍💻.").searchScript("👩")).toBe("No sentences contain “👩”.");
});
test("proposals accept canonical equivalents in both directions", async () => {
  await expect(toolbox("Café grows.").proposeScriptEdit("Cafe\u0301","Tea","Reason")).resolves.toMatchObject({original:"Cafe\u0301"});
  await expect(toolbox("Cafe\u0301 grows.").proposeScriptEdit("Café","Tea","Reason")).resolves.toMatchObject({original:"Café"});
});

test("zero width space counts as whitespace for judge answers and sentence numbers", () => {
  expect(JudgeAnswer.isEmpty(JudgeAnswer.make({text:"\u200b",duration:0}))).toBe(true);
  expect(Judge.sentences(["\u200b3\u200b"],new ScriptDocument(Sample.body,"en"))).toEqual([2]);
});
test("zero width space is trimmed in coach context and queries", async () => {
  const context = CoachContext.part({...Sample.context,note:"\u200b"},[]);
  expect(context?.kind).toBe("context");
  if (context?.kind === "context") expect(context.text).not.toContain("Note:");
  await expect(toolbox("Hello.").searchScript("\u200b")).rejects.toThrow("empty");
});

test("zero-width-space answer gets local feedback without a provider request", async () => {
  const provider = new FakeProvider("openRouter");
  const script = Script.make({id: Sample.scriptID, title: Sample.context.title, body: Sample.body, language: "en", strictness: "verbatim"});
  const result = await new Judge(new ProviderRouter([provider])).assess(
    JudgeAnswer.make({text: "\u200b", duration: 0}), JudgeQuestion.make("Why?", [2]), script, "standard", []);
  expect(result.feedback.coverage).toBe("missing");
  expect(result.feedback.sentences).toEqual([2]);
  expect(result.provider).toBeUndefined();
  expect(provider.calls).toBe(0);
});

test("canonical tool result ID answers the existing call", () => {
  expect(CoachAgent.unansweredCalls(ChatMessage.make({role:"assistant",parts:[toolCall("é","get_script","{}"),toolResult("e\u0301","get_script","ok",false)]}))).toEqual([]);
});
test("Gemini preserves invalid streamed arguments across canonical ID variants", () => {
  const d = new GeminiStreamDecoder();
  for (const event of [
    {event_type:"step.start",index:0,step:{type:"function_call",id:"é",name:"get_script"}},
    {event_type:"step.delta",index:0,delta:{type:"arguments_delta",arguments:"{"}},
    {event_type:"step.stop",index:0},
    {event_type:"interaction.completed",interaction:{status:"requires_action",steps:[{type:"function_call",id:"e\u0301",name:"get_script",arguments:{}}]}}
  ]) d.handle({data:JSON.stringify(event)});
  expect(d.finish().parts).toEqual([toolCall("e\u0301","get_script","{")]);
});
test("ChatPart ignores unknown case keys", () => {
  expect(ChatPart.decode({text:{_0:"hello"},futureCase:{}})).toEqual({kind:"text",text:"hello"});
  expect(() => ChatPart.decode({text:{_0:"hello"},context:{_0:"there"}})).toThrow();
  expect(() => ChatPart.decode({futureCase:{}})).toThrow();
});
// The actual persisted JSON boundary (Storage.JSONCoding uses these helpers).
const storedJSON = (wire: string) => decodeJSONBytes(new TextEncoder().encode(wire));
const questionWire = (raw: string) => '{"text":"Q","sentences":[' + raw + ']}';
const answerWire = (raw: string) => '{"text":"A","duration":0,"fillerCount":' + raw + '}';
const feedbackWire = (raw: string) => '{"coverage":"strong","strengths":"","nextTime":"","sentences":[' + raw + ']}';

test("judge JSONCoding rejects audit integer 100000000000000000000 via shared asInt", () => {
  const raw = "100000000000000000000";
  expect(() => JudgeQuestion.decode(storedJSON(questionWire(raw)))).toThrow("sentences.0");
  expect(() => JudgeAnswer.decode(storedJSON(answerWire(raw)))).toThrow("fillerCount");
  expect(() => JudgeFeedback.decode(storedJSON(feedbackWire("-" + raw)))).toThrow("sentences.0");
});
test("shared storage JSON irreversibly rounds audit integer 9007199254740993", () => {
  // The wire format holds 9007199254740993 exactly; both adjacent wire values
  // become the same Number before the Judge's JSONCoding decoder sees them.
  const exact = storedJSON(questionWire("9007199254740993"));
  const neighbor = storedJSON(questionWire("9007199254740992"));
  expect(exact).toEqual({text:"Q",sentences:[9007199254740992]});
  expect(exact).toEqual(neighbor);
  expect(new TextDecoder().decode(encodeJSONBytes(exact))).toContain("9007199254740992");
});
test.each(["9007199254740993", "9007199254740992", "-9007199254740993",
  "9223372036854775807", "9223372036854775808", "-9223372036854775808", "-9223372036854775809"])(
  "judge JSONCoding rejects unsafe wire integer %s instead of silently rounding", (raw) => {
    expect(() => JudgeQuestion.decode(storedJSON(questionWire(raw)))).toThrow("sentences.0");
    expect(() => JudgeAnswer.decode(storedJSON(answerWire(raw)))).toThrow("fillerCount");
    expect(() => JudgeFeedback.decode(storedJSON(feedbackWire(raw)))).toThrow("sentences.0");
    expect(() => JudgeQuestion.decode(JSONValue.parse(questionWire(raw)))).toThrow("sentences.0");
  });
test("judge JSONCoding round-trips safe integer limits and ordinary values", () => {
  for (const raw of ["-9007199254740991", "0", "3", "9007199254740991"]) {
    const question = storedJSON(questionWire(raw));
    const answer = storedJSON(answerWire(raw));
    const feedback = storedJSON(feedbackWire(raw));
    expect(JudgeQuestion.encode(JudgeQuestion.decode(question))).toEqual(question);
    expect(JudgeAnswer.encode(JudgeAnswer.decode(answer))).toEqual(answer);
    expect(JudgeFeedback.encode(JudgeFeedback.decode(feedback))).toEqual(feedback);
  }
});
test("compact JSON spells numbers exactly", () => {
  expect(JSONValue.jsonString(JSONValue.parse('{"x":1e-07,"y":-0}'))).toBe('{"x":1e-07,"y":-0}');
  expect(JSONValue.jsonString({x:1e-7,y:-0,z:1e16})).toBe('{"x":1e-07,"y":-0,"z":1e+16}');
  expect(JSONValue.jsonString({z:3,"é":6,A:2,a:1,"2":5,"10":4,e:7})).toBe('{"10":4,"2":5,"A":2,"a":1,"e":7,"z":3,"é":6}');
});
test("JSON canonical dictionary keys keep first spelling and value", () => {
  const value = JSONValue.parse('{"é":1,"e\\u0301":2}');
  expect(JSONValue.jsonString(value)).toBe('{"é":1}');
  expect(JSONValue.subscript(value,"e\u0301")).toBe(1);
  expect(JSONValue.jsonString({"é":1,"e\u0301":2})).toBe('{"é":1}');
});
test("SSE ignores a colon joined to a combining mark", () => {
  const p = new SSEParser();
  p.feed("data:\u0301x");
  expect(p.feed("")).toBeUndefined();
});
test("judge extracts only standalone brace characters", () => {
  expect(Judge.jsonObject('{"question":"Why?"}\u0301')).toBeUndefined();
});
test("context prefix comparison respects grapheme boundaries", () => {
  const line = CoachContext.scriptLine(Sample.context);
  const history = [ChatMessage.make({role:"user",parts:[{kind:"context",text:line+"\u0301"}]})];
  expect(CoachContext.part(Sample.context,history)).toBeDefined();
});
test("Retry-After accepts finite hexadecimal doubles", () => {
  expect(CloudTransport.retryAfter(new Response(null,{headers:{"retry-after":"0x1p2"}}))).toBe(4);
  expect(CloudTransport.retryAfter(new Response(null,{headers:{"retry-after":"1.5"}}))).toBe(1.5);
  for (const value of ["nan","inf","Infinity","1e999"]) {
    expect(CloudTransport.retryAfter(new Response(null,{headers:{"retry-after":value}}))).toBeUndefined();
  }
});

const precisionID = "00000000-0000-0000-0000-0000000000AA";

test.each([1.125678, -1.125678, 818734567.123456])("ChatMessage preserves wire timestamp %s", (seconds) => {
  const wire = {id: precisionID, role: "user", parts: [], createdAt: seconds};
  const decoded = ChatMessage.decode(wire);
  expect(decoded.createdAt).toBeInstanceOf(Date);
  expect(ChatMessage.encode(decoded)).toEqual(wire);
  expect(ChatMessage.encode(structuredClone(decoded))).toEqual(wire);
  expect(ChatMessage.encode(ChatMessage.make(decoded))).toEqual(wire);
  decoded.createdAt.setTime(decoded.createdAt.getTime() + 1000);
  expect(ChatMessage.encode(decoded).createdAt).not.toBe(seconds);
});

test.each([1.125678, -1.125678, 818734567.123456])("JudgeExchange preserves wire timestamp %s", (seconds) => {
  const wire = {id: precisionID, question: {text: "Why?", sentences: [0]}, askedAt: seconds};
  const decoded = JudgeExchange.decode(wire);
  expect(decoded.askedAt).toBeInstanceOf(Date);
  expect(JudgeExchange.encode(decoded)).toEqual(wire);
  expect(JudgeExchange.encode(structuredClone(decoded))).toEqual(wire);
  expect(JudgeExchange.encode(JudgeExchange.make(decoded))).toEqual(wire);
  decoded.askedAt.setTime(decoded.askedAt.getTime() + 1000);
  expect(JudgeExchange.encode(decoded).askedAt).not.toBe(seconds);
});
