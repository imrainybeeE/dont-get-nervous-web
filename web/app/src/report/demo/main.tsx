import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { SessionClock } from "../../../../src/Rehearsal/index.ts";
import { TakeMode } from "../../../../src/RehearsalAnalysis/index.ts";
import { BackendProvider, useBackend } from "../../backend/BackendContext.tsx";
import type { Backend } from "../../backend/Backend.ts";
import { demoScenarios, scriptedDemoTake, type DemoScenario } from "../../backend/demoTakes/index.ts";
import { createDocumentActions } from "../../data/documents.ts";
import { initializeAppearance } from "../../data/appearance.ts";
import { messageForError } from "../../data/messages.ts";
import { ToastProvider } from "../../components/Toast.tsx";
import { Button } from "../../components/Button.tsx";
import { ReportSheet } from "../ReportSheet.tsx";
import "../../theme/tokens.css";
import "../../theme/primitives.css";

const query = new URLSearchParams(location.search);
const requested = query.get("scheme");
initializeAppearance(requested === "light" || requested === "dark" ? requested : undefined);
const scenario = demoScenarios.find(item => item === query.get("take")) ?? "clean";
const language = query.get("lang") === "zh" ? "zh" : query.get("lang") === "ms" ? "ms" : "en";
/** Run the real speech source and session tick loop on a deterministic
 * timeline, including ticks during silence. No wall-clock waiting or
 * shortening of the recorded word/ pause times. */
class DemoClock implements SessionClock {
  #now = 0;
  #sleepers = new Set<{ at: number; wake(): void }>();
  get now() { return this.#now; }
  sleep(seconds: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal.aborted) { reject(signal.reason); return; }
      const sleeper = {
        at: this.#now + seconds,
        wake: () => {
          this.#sleepers.delete(sleeper);
          signal.removeEventListener("abort", abort);
          resolve();
        },
      };
      const abort = () => { this.#sleepers.delete(sleeper); reject(signal.reason); };
      signal.addEventListener("abort", abort, { once: true });
      this.#sleepers.add(sleeper);
    });
  }
  async advance(seconds: number) {
    const end = this.#now + seconds;
    for (;;) {
      const next = Math.min(...Array.from(this.#sleepers, sleeper => sleeper.at));
      if (next > end + 1e-9) break;
      this.#now = Math.max(this.#now, Math.min(next, end));
      for (const sleeper of [...this.#sleepers]) if (sleeper.at <= next + 1e-9) sleeper.wake();
      // Both the scheduled source and the async stream consumer resume here.
      for (let i = 0; i < 8; i++) await Promise.resolve();
    }
    this.#now = end;
  }
}
const clock = new DemoClock();

async function seed(backend: Backend, latest: DemoScenario) {
  const created = await createDocumentActions(backend).createDocument({ kind: "sample", language, strictness: "verbatim" });
  if (!created.ok) throw created.error;
  const script = created.value.tabs[0]?.script;
  if (!script) throw new Error("The demo sample has no tab.");
  let takeID = "";
  for (const variant of ["miss", "clean", latest] as const) {
    const demo = scriptedDemoTake(script, variant);
    const session = await backend.createRehearsalSession(script.id, TakeMode.fullRun, { ...demo.options, blackout: true });
    await session.start();
    await clock.advance(demo.duration);
    const result = await session.finish();
    const saved = await backend.saveRehearsal(result);
    takeID = saved.id;
  }
  return { script, takeID };
}

function Demo() {
  const backend = useBackend();
  const task = useRef<Promise<Awaited<ReturnType<typeof seed>>> | undefined>(undefined);
  const [saved, setSaved] = useState<Awaited<ReturnType<typeof seed>>>();
  const [error, setError] = useState<string>();
  const [open, setOpen] = useState(true);
  useEffect(() => {
    let active = true;
    const run = task.current ??= seed(backend, scenario);
    void run.then(value => { if (active) setSaved(value); }, reason => { if (active) setError(messageForError(reason).text); });
    return () => { active = false; };
  }, [backend]);
  if (error) return <p role="alert">{error}</p>;
  if (!saved) return <p role="status">Preparing demo takes…</p>;
  return <div className="report-demo-slab">
    <div className="report-demo-script" inert={open}>
      {!open && <Button onClick={() => setOpen(true)}>Open report</Button>}
      <h2>{saved.script.title}</h2><p>{saved.script.body}</p>
    </div>
    <ReportSheet scriptID={saved.script.id} takeID={saved.takeID} demo open={open}
      onClose={() => setOpen(false)} onShowSentence={() => setOpen(false)} onRehearseAgain={() => setOpen(false)}/>
  </div>;
}

import.meta.hot?.on("vite:beforeFullReload", (payload: { path?: string }) => { payload.path = "/__report-demo__.html"; });
createRoot(document.getElementById("root")!).render(
  <BackendProvider options={{ clock }} renderError={(error, retry) => <><p role="alert">{messageForError(error).text}</p><Button onClick={retry}>Try again</Button></>}>
    <ToastProvider><Demo/></ToastProvider>
  </BackendProvider>,
);
