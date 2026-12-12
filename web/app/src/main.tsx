import "./styles.ts";
import "./prewarm.ts";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { registerAppWorker } from "./registerAppWorker.ts";
import { initializeAppearance } from "./data/appearance.ts";
import { seedExampleTheme } from "./theme/seedExampleTheme.ts";

// Saved appearance applies before the first paint. ?scheme= (evidence captures) overrides it without saving.
const requested = new URLSearchParams(location.search).get("scheme");
initializeAppearance(requested === "light" || requested === "dark" ? requested : undefined);
seedExampleTheme();
const root = document.getElementById("root");
if (!root) throw new Error("Missing #root");
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
void registerAppWorker().catch(error => console.warn("Offline app setup failed:", error));
