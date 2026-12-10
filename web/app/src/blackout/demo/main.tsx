import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import en from "../../../../../samples/pitch-en.txt?raw";
import ms from "../../../../../samples/pitch-ms.txt?raw";
import zh from "../../../../../samples/pitch-zh.txt?raw";
import "../../theme/tokens.css";
import "../../theme/primitives.css";
import { initializeAppearance } from "../../data/appearance.ts";
import { HanReading } from "../../../../src/ScriptModel/index.ts";
import { BlackoutDemo } from "./BlackoutDemo.tsx";
import { demoScript } from "./demoSession.ts";

// ?lang=en|ms|zh  ?speed=3  ?sparks=off  ?hints=off  ?scheme=light|dark (overrides the saved scheme without saving)
const query = new URLSearchParams(location.search);
const language = query.get("lang") === "zh" ? "zh" : query.get("lang") === "ms" ? "ms" : "en";
const speed = Number(query.get("speed")) > 0 ? Number(query.get("speed")) : 1;
const scheme = query.get("scheme");
initializeAppearance(scheme === "light" || scheme === "dark" ? scheme : undefined);
document.documentElement.lang = language === "zh" ? "zh-Hans" : language;
await HanReading.load();
const script = demoScript({ en, ms, zh }[language], language);

// Other pages edited on the dev server broadcast full reloads; never let one cut off a live take.
import.meta.hot?.on("vite:beforeFullReload", (payload: { path?: string }) => {
  if (window.blackout?.session) payload.path = "/__blackout-live-take__.html";
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BlackoutDemo script={script} speed={speed} sparks={query.get("sparks") !== "off"} hints={query.get("hints") !== "off"} />
  </StrictMode>,
);
