// Whether this checkout builds the app with its own OpenRouter key (VITE_OPENROUTER_KEY in app/.env.local). With it, AI
// that is off offers one tap to turn on the free AI; without it, the student is sent to AI settings.
import { readFileSync } from "node:fs";
export function hasBuiltInKey() {
  try { return /^VITE_OPENROUTER_KEY=\S+/m.test(readFileSync(new URL("../.env.local", import.meta.url), "utf8")); }
  catch { return false; }
}
