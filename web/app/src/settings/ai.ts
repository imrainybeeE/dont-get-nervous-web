import { OpenRouterProvider, ProviderID } from "../../../src/CoachAgent/index.ts";
import type { JudgeDifficulty } from "../data/settings.ts";

export const providers: Record<ProviderID, { name: string; keyURL: string; keyHost: string; prefix: string; placeholder: string; free?: true }> = {
  openRouter: { name: "OpenRouter", keyURL: "https://openrouter.ai/keys", keyHost: "openrouter.ai", prefix: "sk-or-", placeholder: "sk-or-v1-…", free: true },
  claude: { name: "Claude", keyURL: "https://console.anthropic.com/settings/keys", keyHost: "console.anthropic.com", prefix: "sk-ant-", placeholder: "sk-ant-…" },
  gemini: { name: "Gemini", keyURL: "https://aistudio.google.com/apikey", keyHost: "aistudio.google.com", prefix: "AIza", placeholder: "AIza…" },
};

/** What is wrong with a pasted key, judged only by its shape: a key is never sent anywhere to check it. */
export function keyProblem(id: ProviderID, key: string): string | undefined {
  const { name, prefix } = providers[id];
  const other = ProviderID.allCases.find(each => each !== id && key.startsWith(providers[each].prefix));
  if (other) return `That key is for ${providers[other].name}. Paste it under ${providers[other].name}, or paste your ${name} key here.`;
  if (!key.startsWith(prefix)) return `That doesn't look like a key for ${name}. ${name} keys start with ${prefix}`;
  if (/\s/.test(key)) return "A key has no spaces. Copy it again from the page where you made it.";
  if (key.length < 30) return "That key is too short. Copy the whole key.";
  return undefined;
}

/** The synced order, with any service it leaves out at the end so every service can be set up. */
export function providerOrder(order: readonly ProviderID[]): ProviderID[] {
  return [...order, ...ProviderID.allCases.filter(id => !order.includes(id))];
}

/** `builtIn`: the app has its own free key for this service, so it works without one from the student. */
export function providerStatus(allowed: boolean, hasKey: boolean, builtIn = false): string {
  if (builtIn && !hasKey) return allowed ? "Ready. It's free, and no key is needed." : "Off on this device. Switch it on to use it free, with no key.";
  if (!allowed) return hasKey ? "Off on this device." : "Off on this device. Add a key to switch it on.";
  return hasKey ? "Saved. It's tried the first time the coach or judge needs it." : "Add a key to use it.";
}

export const toughness: Record<JudgeDifficulty, { label: string; description: string }> = {
  gentle: { label: "Gentle", description: "Clear questions about your main points, with supportive feedback." },
  standard: { label: "Standard", description: "Asks for the reasons and examples behind your main points." },
  tough: { label: "Tough", description: "Probes your evidence and its limits, and follows up on vague answers." },
};

const { recommended, backups, freeRouter } = OpenRouterProvider;
const modelNames: Record<string, string> = { [recommended]: "Nemotron 3.5 Super", [backups[0]]: "Nemotron 3 Ultra", [freeRouter]: "Any free model" };
const freeModels = [recommended, ...backups];

/** The free OpenRouter models the app knows, by name; "other" is any other model ID, typed in. */
export const modelChoices: readonly { value: string; label: string }[] =
  [...freeModels.map(id => ({ value: id, label: modelNames[id] ?? id })), { value: "other", label: "Other" }];
export const modelChoice = (model: string) => freeModels.includes(model) ? model : "other";

/** What OpenRouter tries after the chosen model (its backups, as AppSettings asks for them). */
export function modelFallbackText(model: string): string {
  const next = backups.filter(id => id !== model).map(id => id === freeRouter ? "any free model" : modelNames[id] ?? id);
  return next.length ? `When it's busy, OpenRouter tries ${next.join(", then ")}.` : "";
}
