import { expect, test } from "vitest";
import { Script } from "../../src/ScriptModel/index.ts";
import { ChatMessage, Judge, JudgeAnswer, JudgeExchange, JudgeFeedback, JudgeQuestion, ProviderRouter } from "../../src/CoachAgent/index.ts";
import { JudgePrompt } from "../../src/CoachAgent/Judge.ts";
import { FakeProvider, reply, Sample } from "./TestSupport.ts";

const script = Script.make({ id: Sample.scriptID, title: "Refill, Don't Landfill", body: Sample.body, language: "en", strictness: "verbatim" });
const judge = (provider: FakeProvider) => new Judge(new ProviderRouter([provider]));
const firstPrompt = (provider: FakeProvider) => ChatMessage.text(provider.histories[0]![0]!);

test("a question is read from a fenced reply with its sentences", async () => {
  const provider = new FakeProvider("openRouter", () => reply('```json\n{"question": "Why a refill station?", "sentences": [3, 99, 3, 1]}\n```'));
  const asked = await judge(provider).ask(script, "tough", []);
  expect(asked.question).toEqual(JudgeQuestion.make("Why a refill station?", [0, 2]));
  expect(asked.provider).toBe("openRouter");
  const prompt = firstPrompt(provider);
  expect(prompt).toContain("S1 ");
  expect(prompt).toContain(JudgePrompt.describe("tough"));
  expect(prompt).toContain("No questions have been asked yet.");
});

test("a reply without JSON is asked for once more", async () => {
  const provider = new FakeProvider("openRouter", (call) => reply(call === 0 ? "Sure! Here is my question: why plastic?" : '{"question": "Why plastic?", "sentences": [1]}'));
  const asked = await judge(provider).ask(script, "standard", []);
  expect(asked.question.text).toBe("Why plastic?");
  expect(provider.calls).toBe(2);
  expect(ChatMessage.text(provider.histories[1]!.at(-1)!)).toBe("Reply with only the JSON object asked for, with every field filled in.");
  const stubborn = new FakeProvider("openRouter", () => reply("No JSON here."));
  await expect(judge(stubborn).ask(script, "standard", [])).rejects.toMatchObject({ reason: { kind: "badResponse", message: "The judge's reply couldn't be read." } });
  expect(stubborn.calls).toBe(2);
});

test("feedback is read and an incomplete one is an error", async () => {
  const question = JudgeQuestion.make("How many bottles?", [1]);
  const answer = JudgeAnswer.make({ text: "About two hundred a day", duration: 2.4, fillerCount: 1, longestPause: 0.8 });
  const provider = new FakeProvider("claude", () => reply('{"coverage": "partial", "strengths": "You gave the number.", "nextTime": "Say what it means.", "sentences": [2]}'));
  const assessed = await judge(provider).assess(answer, question, script, "gentle", []);
  expect(assessed.feedback).toEqual(JudgeFeedback.make({ coverage: "partial", strengths: "You gave the number.", nextTime: "Say what it means.", sentences: [1] }));
  const prompt = firstPrompt(provider);
  expect(prompt).toContain("About two hundred a day");
  expect(prompt).toContain("2 s, 1 filler words, longest pause 0.8 s");
  const vague = new FakeProvider("claude", () => reply('{"coverage": "great"}'));
  await expect(judge(vague).assess(answer, question, script, "gentle", [])).rejects.toMatchObject({ reason: { kind: "badResponse", message: "The judge's feedback was incomplete." } });
  expect(vague.calls).toBe(2);
});

test("loosely formatted replies are still read", async () => {
  const question = JudgeQuestion.make("Why?", []);
  const answer = JudgeAnswer.make({ text: "Because of waste", duration: 0 });
  const provider = new FakeProvider("openRouter", (call) => reply(call === 0 ? '{"strengths": "Clear."}'
    : '{"coverage": " Partial ", "strengths": "Clear.", "nextTime": "Add the number.", "sentences": ["S2", "3", "s1", "S99"]}'));
  const assessed = await judge(provider).assess(answer, question, script, "standard", []);
  expect(assessed.feedback.coverage).toBe("partial");
  expect(assessed.feedback.sentences).toEqual([0, 1, 2]);
  expect(provider.calls).toBe(2);
  expect(firstPrompt(provider)).toContain("(0 filler words)");
});

test("an empty answer gets feedback without asking an AI", async () => {
  const provider = new FakeProvider("openRouter");
  const question = JudgeQuestion.make("Why?", [2]);
  const assessed = await judge(provider).assess(JudgeAnswer.make({ text: "  ", duration: 0 }), question, script, "standard", []);
  expect(assessed.feedback.coverage).toBe("missing");
  expect(assessed.feedback.sentences).toEqual([2]);
  expect(assessed.provider).toBeUndefined();
  expect(provider.calls).toBe(0);
});
test("coverage alone is incomplete feedback and must be retried", async () => {
  const question = JudgeQuestion.make("Why?", []);
  const answer = JudgeAnswer.make({ text: "Because of waste", duration: 1 });
  const provider = new FakeProvider("openRouter", () => reply('{"coverage":"strong"}'));
  await expect(judge(provider).assess(answer, question, script, "standard", [])).rejects.toMatchObject({
    reason: { kind: "badResponse", message: "The judge's feedback was incomplete." },
  });
  expect(provider.calls).toBe(2);
});
test("feedback must include coaching and sentence references, allowing no strengths for missing coverage", async () => {
  const question = JudgeQuestion.make("Why?", []);
  const answer = JudgeAnswer.make({ text: "I do not know", duration: 1 });
  const provider = new FakeProvider("openRouter", (call) => reply(call === 0
    ? '{"coverage":"missing","strengths":"","nextTime":"   ","sentences":[]}'
    : '{"coverage":"missing","strengths":"","nextTime":"Explain the reason.","sentences":[3]}'));
  expect((await judge(provider).assess(answer, question, script, "standard", [])).feedback.nextTime).toBe("Explain the reason.");
  expect(provider.calls).toBe(2);
  const noReferences = new FakeProvider("openRouter", () => reply('{"coverage":"strong","strengths":"Clear.","nextTime":"Add detail."}'));
  await expect(judge(noReferences).assess(answer, question, script, "standard", [])).rejects.toMatchObject({ reason: { kind: "badResponse" } });
});

test("earlier questions and answers are in the prompt", async () => {
  const earlier = [JudgeExchange.make({
    question: JudgeQuestion.make("Who uses the station?"), answer: JudgeAnswer.make({ text: "Students", duration: 1 }),
    feedback: JudgeFeedback.make({ coverage: "strong", strengths: "", nextTime: "" }),
  })];
  const provider = new FakeProvider("openRouter", () => reply('{"question": "What does it cost?", "sentences": [1]}'));
  await judge(provider).ask(script, "standard", earlier);
  const prompt = firstPrompt(provider);
  expect(prompt).toContain("1. Q: Who uses the station?");
  expect(prompt).toContain("A: Students");
  expect(prompt).toContain("Answer was: strong");
});

test("questions without real references and exact repeats are retried", async () => {
  const earlier = [JudgeExchange.make({ question: JudgeQuestion.make("Why plastic?", [0]) })];
  for (const invalid of [{ question: "Why plastic?", sentences: [1] }, { question: "Why refill?", sentences: [999] }]) {
    const provider = new FakeProvider("openRouter", call => reply(JSON.stringify(call === 0 ? invalid : { question: "How does the refill station work?", sentences: [2] })));
    expect((await judge(provider).ask(script, "standard", earlier)).question.sentences).toEqual([1]);
    expect(provider.calls).toBe(2);
  }
});

test("practice instructions using answer as a verb are not model answers", async () => {
  const provider = new FakeProvider("openRouter", () => reply('{"coverage":"partial","strengths":"You identified the problem.","nextTime":"You should answer in one clear sentence using S2.","sentences":[2]}'));
  const feedback = await judge(provider).assess(JudgeAnswer.make({ text: "Plastic waste.", duration: 1 }), JudgeQuestion.make("Why?", [1]), script, "standard", []);
  expect(feedback.feedback.nextTime).toContain("You should answer");
  expect(provider.calls).toBe(1);
});

test.each(["ms", "zh"] as const)("empty answers receive localised feedback in %s without an AI call", async language => {
  const provider = new FakeProvider("openRouter");
  const local = Script.make({ title: "Pitch", body: language === "ms" ? "Ini ucapan saya." : "这是我的演讲。", language });
  const result = await judge(provider).assess(JudgeAnswer.make({ text: "", duration: 0 }), JudgeQuestion.make("Why?", [0]), local, "standard", []);
  expect(result.feedback.nextTime).toContain(language === "ms" ? "Tarik nafas" : "深呼吸");
  expect(provider.calls).toBe(0);
});
