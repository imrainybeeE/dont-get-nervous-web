import { ProviderID } from "../../../src/CoachAgent/index.ts";
import type { JudgeDifficulty } from "../data/settings.ts";

export const providers: Record<ProviderID, { name: string; prefix: string }> = {
  openRouter: { name: "OpenRouter", prefix: "sk-or-" },
  claude: { name: "Claude", prefix: "sk-ant-" },
  gemini: { name: "Gemini", prefix: "AIza" },
};

/** The service a pasted key is for, told by its prefix. Settings takes Claude and Gemini keys only. */
export const providerForKey = (key: string): ProviderID | undefined =>
  (["claude", "gemini"] as const).find(id => key.startsWith(providers[id].prefix));

/** What is wrong with a pasted key, judged only by its shape: a key is never sent anywhere to check it. */
export function keyProblem(key: string): string | undefined {
  if (!providerForKey(key)) return "That doesn't look like a Claude or Gemini key. Claude keys start with sk-ant-";
  if (/\s/.test(key)) return "A key has no spaces. Copy it again from the page where you made it.";
  if (key.length < 30) return "That key is too short. Copy the whole key.";
  return undefined;
}

/** Off sends nothing anywhere; free uses the app's own Claude; own uses the one key saved on this device. */
export type AIMode = "free" | "own" | "off";

export function aiMode(allowed: readonly ProviderID[], hasKey: Readonly<Record<ProviderID, boolean>>, freeAI: boolean): AIMode {
  if (allowed.some(id => hasKey[id])) return "own";
  return freeAI && allowed.includes("claude") ? "free" : "off";
}

export const toughness: Record<JudgeDifficulty, { label: string; description: string }> = {
  gentle: { label: "Gentle", description: "Clear questions about your main points, with supportive feedback." },
  standard: { label: "Standard", description: "Asks for the reasons and examples behind your main points." },
  tough: { label: "Tough", description: "Probes your evidence and its limits, and follows up on vague answers." },
};
