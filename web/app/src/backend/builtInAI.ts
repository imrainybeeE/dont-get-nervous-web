import { ClaudeProvider, type ProviderID } from "../../../src/CoachAgent/index.ts";

/** The path of the app's built-in Claude (web/functions/api/claude.ts), from VITE_CLAUDE_PROXY. The proxy holds the
 *  owner's Anthropic key on the server; without the setting the app has no built-in AI. */
export function builtInClaudeProxy(): string | undefined {
  return import.meta.env.VITE_CLAUDE_PROXY?.trim() || undefined;
}

/** The Claude provider's key on a device with none of its own: it only marks requests for the proxy, which adds the
 *  real key. */
export const builtInClaudeKey = "dgn-built-in-claude";

/** Whether the app works with this service without a key from the student. */
export function hasBuiltIn(id: ProviderID): boolean {
  return id === "claude" && !!builtInClaudeProxy();
}

/** The key the app supplies for a service when the device has none. */
export function builtInKey(id: ProviderID): string | undefined {
  return hasBuiltIn(id) ? builtInClaudeKey : undefined;
}

/** What one tap of "Turn on the free AI" allows. */
export function freeAIProviders(): ProviderID[] {
  return hasBuiltIn("claude") ? ["claude"] : [];
}

/** Sends the Claude provider's built-in requests to the proxy. A student's own key still goes straight to Anthropic. */
export function routeBuiltInClaude(fetch: typeof globalThis.fetch, proxy = builtInClaudeProxy()): typeof globalThis.fetch {
  if (!proxy) return fetch;
  return (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const headers = new Headers(init?.headers);
    if (url !== String(ClaudeProvider.defaultEndpoint) || headers.get("x-api-key") !== builtInClaudeKey) return fetch(input, init);
    headers.delete("x-api-key");
    headers.delete("anthropic-dangerous-direct-browser-access");
    return fetch(proxy, { ...init, headers });
  };
}
