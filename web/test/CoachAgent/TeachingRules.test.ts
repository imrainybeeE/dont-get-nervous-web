import { expect, test } from "vitest";
import { Script, ScriptDocument } from "../../src/ScriptModel/index.ts";
import { ChatMessage, CoachAgent, CoachPrompt, CoachTools, InMemoryCoachToolbox, Judge, JudgeAnswer, JudgeQuestion, ProviderRouter } from "../../src/CoachAgent/index.ts";
import { JudgePrompt } from "../../src/CoachAgent/Judge.ts";
import { CoachToolRunner } from "../../src/CoachAgent/CoachTools.ts";
import { appended, collect, FakeProvider, reply, Sample, toolCall } from "./TestSupport.ts";

const script = Script.make({ id: Sample.scriptID, title: "Refill", body: Sample.body, language: "en", strictness: "verbatim" });
const question = JudgeQuestion.make("Why a refill station?", [1, 2]);
const answer = JudgeAnswer.make({ text: "To reduce plastic.", duration: 3 });
const valid = { coverage: "partial", strengths: "You identified the problem.", nextTime: "Use S3 to explain how it works.", sentences: [3] };

test.each([
  { ...valid, sentences: [] },
  { ...valid, sentences: [0, 99, "S99"] },
  { ...valid, modelAnswer: "We built a refill station that tracks every bottle saved." },
  { ...valid, nextTime: 'Say: "We built a refill station that tracks every bottle saved."' },
  { ...valid, nextTime: "Our refill station tracks each bottle saved." },
  { ...valid, nextTime: "You could say we built a refill station." },
  { ...valid, nextTime: "你可以这样回答：我们建立了补水站。" },
  { ...valid, nextTime: "Contoh jawapan: Kami membina stesen isi semula." },
])("judge retries unusable or answer-writing feedback: %j", async (invalid) => {
  const provider = new FakeProvider("openRouter", (call) => reply(JSON.stringify(call === 0 ? invalid : valid)));
  const result = await new Judge(new ProviderRouter([provider])).assess(answer, question, script, "standard", []);
  expect(provider.calls).toBe(2);
  expect(result.feedback).toMatchObject({ ...valid, sentences: [2] });
});

test("judge rejects two replies with no usable references", async () => {
  const provider = new FakeProvider("openRouter", () => reply(JSON.stringify({ ...valid, sentences: [] })));
  await expect(new Judge(new ProviderRouter([provider])).assess(answer, question, script, "standard", [])).rejects.toMatchObject({ reason: { kind: "badResponse" } });
  expect(provider.calls).toBe(2);
});

test("coach offers at most one drill across tool rounds", async () => {
  const provider = new FakeProvider("openRouter", (call) => call < 2 ? ChatMessage.make({ role: "assistant", parts: [
    toolCall(String(call), "suggest_drill", JSON.stringify({ start_sentence: call + 3, end_sentence: call + 3, reason: "Practise this trouble spot." })),
  ] }) : reply("Try S3."));
  const { events, error } = await collect(new CoachAgent(new ProviderRouter([provider]), Sample.toolbox()).send("What should I practise?", [], Sample.context));
  expect(error).toBeUndefined();
  expect(events.filter(e => e.kind === "drillSuggested")).toHaveLength(1);
  expect(appended(events).flatMap(m => m.parts).filter(p => p.kind === "toolResult").map(p => p.isError)).toEqual([false, true]);
});

test("coach cannot propose a whole speech replacement, even a short speech", async () => {
  const body = "First idea. Second idea.";
  const toolbox = InMemoryCoachToolbox.make({ title: "Short", document: new ScriptDocument(body, "en") });
  const runner = CoachToolRunner.make(toolbox, () => {});
  expect((await runner.execute("propose_script_edit", JSON.stringify({ original: body, replacement: "A different speech.", reason: "Shorter." }))).isError).toBe(true);
  expect((await runner.execute("propose_script_edit", JSON.stringify({ original: body.slice(0, -1), replacement: "A different speech", reason: "Shorter." }))).isError).toBe(true);
  expect(await toolbox.script()).toContain("S1 First idea.");
});

test("coach tools are scoped to the current script and proposals leave it unchanged", async () => {
  const toolbox = Sample.toolbox();
  const before = await toolbox.script();
  const provider = new FakeProvider("openRouter", (call) => call === 0 ? ChatMessage.make({ role: "assistant", parts: [
    toolCall("other", "get_script", '{"script_id":"other"}'),
    toolCall("take", "get_take_details", '{"take_id":"foreign-take"}'),
    toolCall("write", "apply_script_edit", '{}'),
    toolCall("valid", "get_take_details", '{"take_id":"t1"}'),
    toolCall("proposal", "propose_script_edit", '{"original":"Small habits change big numbers.","replacement":"Small habits add up.","reason":"Easier recall."}'),
  ] }) : reply("Consider the proposal."));
  const { events, error } = await collect(new CoachAgent(new ProviderRouter([provider]), toolbox).send("Help", [], Sample.context));
  expect(error).toBeUndefined();
  expect(appended(events).flatMap(m => m.parts).filter(p => p.kind === "toolResult").map(p => p.isError)).toEqual([true, true, true, false, false]);
  expect(events.find(e => e.kind === "proposal")).toMatchObject({ proposal: { scriptID: Sample.scriptID, status: "pending" } });
  expect(await toolbox.script()).toBe(before);
  expect(CoachTools.specs.map(s => s.name)).not.toContain("apply_script_edit");
});

test("system prompts protect learning, evidence, privacy and authorship", () => {
  expect(CoachPrompt.system).toMatch(/never write/i);
  expect(CoachPrompt.system).toMatch(/only.*accept/i);
  expect(CoachPrompt.system).toMatch(/one.*drill/i);
  expect(CoachPrompt.system).toMatch(/no .*points/i);
  expect(CoachPrompt.system).toMatch(/chosen AI provider/i);
  expect(CoachPrompt.system).toMatch(/English, Malay.*Chinese/i);
  expect(JudgePrompt.system).toMatch(/never write.*model answer/i);
  expect(JudgePrompt.system).toMatch(/sentence.*number/i);
});
