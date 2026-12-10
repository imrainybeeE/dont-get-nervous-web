import { expect, test } from "vitest";
import { ChatMessage, ClaudeProvider, CoachAgent, GeminiProvider, ProviderRouter, type LanguageModelProvider } from "../../src/CoachAgent/index.ts";
import { appended, collect, Sample } from "./TestSupport.ts";

// Real round trips, enabled separately by environment variables.
async function roundTrip(provider: LanguageModelProvider): Promise<void> {
  const agent = new CoachAgent(new ProviderRouter([provider]), Sample.toolbox());
  const first = await collect(agent.send(
    "Use get_script, then tell me how many sentences my speech has. Answer with the number only.",
    [], Sample.context,
  ));
  if (first.error !== undefined) throw first.error;
  expect(first.events).toContainEqual({ kind: "toolStarted", name: "get_script" });
  expect(first.events).toContainEqual({ kind: "toolFinished", name: "get_script", isError: false });
  const history = appended(first.events);
  const last = history.at(-1);
  expect(last?.role).toBe("assistant");
  expect(last && ChatMessage.text(last)).toContain("6");

  const second = await collect(agent.send("What is sentence 5? Quote it.", history, Sample.context));
  if (second.error !== undefined) throw second.error;
  const reply = appended(second.events).filter((message) => message.role === "assistant").map(ChatMessage.text);
  expect(reply.at(-1)?.toLocaleLowerCase()).toContain("small habits");
}

test.skipIf(!process.env.ANTHROPIC_API_KEY)("claude", async () => {
  await roundTrip(ClaudeProvider.make({ apiKey: () => process.env.ANTHROPIC_API_KEY }));
}, 120_000);

test.skipIf(!process.env.GEMINI_API_KEY)("gemini", async () => {
  await roundTrip(GeminiProvider.make({ apiKey: () => process.env.GEMINI_API_KEY }));
}, 120_000);
