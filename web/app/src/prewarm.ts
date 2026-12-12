// main.tsx's first import after the styles. The buddy's context is made in the first task after the app starts, while
// its storage opens, and the GPU compiles its shaders meanwhile; making it here would hold up the app's start.
import { prewarmLiquidSurface } from "./mascot/surface.ts";

setTimeout(prewarmLiquidSurface);
