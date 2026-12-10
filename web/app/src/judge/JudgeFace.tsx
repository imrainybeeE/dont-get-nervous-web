import { Buddy } from "../mascot/Buddy.tsx";
import type { LiquidState } from "../mascot/liquid.ts";
import "../home/home.css";

export function JudgeFace({ state = "idle", className = "" }: { state?: LiquidState; className?: string }) {
  return <Buddy role="judge" state={state} className={`judge-face ${className}`} />;
}
