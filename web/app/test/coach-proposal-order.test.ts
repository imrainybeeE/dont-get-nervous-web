import { expect, test } from "vitest";
import { ChatMessage, ScriptEditProposal } from "../../src/CoachAgent/index.ts";
import { questionsForProposals } from "../src/data/coach.ts";

const say = (role: "user" | "assistant", text: string) => ChatMessage.make({ role, parts: [{ kind: "text", text }] });
const offer = (original: string, replacement: string) => ChatMessage.make({ role: "assistant", parts: [{ kind: "toolCall", id: crypto.randomUUID(), name: "propose_script_edit",
  argumentsJSON: JSON.stringify({ original, replacement, reason: "Warmer." }) }] });
const result = () => ChatMessage.make({ role: "user", parts: [{ kind: "toolResult", callID: "x", name: "propose_script_edit", content: "Shown.", isError: false }] });

test("an offered edit belongs to the student's question it answered, not the latest one", () => {
  const first = say("user", "Fix my opening?"), second = say("user", "And the ending?");
  const proposal = ScriptEditProposal.make({ scriptID: "s", original: "Hello.", replacement: "Good morning, judges.", reason: "Warmer." });
  const history = [first, offer("Hello.", "Good morning, judges."), result(), say("assistant", "Would you like this opening?"), second, say("assistant", "End on your call to action.")];
  expect(questionsForProposals(history, [proposal]).get(proposal.id)).toBe(first.id);
});

test("the same edit offered again later belongs with the later question", () => {
  const first = say("user", "Fix my opening?"), again = say("user", "Try the opening once more?");
  const proposal = ScriptEditProposal.make({ scriptID: "s", original: "Hello.", replacement: "Good morning.", reason: "Warmer." });
  const history = [first, offer("Hello.", "Good morning."), result(), again, offer("Hello.", "Good morning."), result()];
  expect(questionsForProposals(history, [proposal]).get(proposal.id)).toBe(again.id);
});
