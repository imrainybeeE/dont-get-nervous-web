// The app's own OpenRouter key, from VITE_OPENROUTER_KEY in web/app/.env.local (git-ignored). It ships inside the app,
// so anyone can read it: it must be a free key with no credit, and it is used only when this device has no key of its own.
export function builtInOpenRouterKey(): string | undefined {
  return import.meta.env.VITE_OPENROUTER_KEY?.trim() || undefined;
}
