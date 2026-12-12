import { fragmentShader, vertexShader } from "./shader.ts";

/** A buddy's canvas with its WebGL context and linked program; `gl` is null where WebGL 2 is unavailable or failed. */
export interface LiquidSurface { canvas: HTMLCanvasElement; gl: WebGL2RenderingContext | null; program: WebGLProgram | null }

let spare: LiquidSurface | undefined;

/** Called as the app loads: the GPU compiles the first buddy's shaders while the app's code evaluates, instead of
 * after Home has rendered. The first buddy adopts this surface. */
export function prewarmLiquidSurface() { spare ??= startSurface(); }

export function takeLiquidSurface(): LiquidSurface {
  const surface = spare ?? startSurface();
  spare = undefined;
  return surface;
}

function startSurface(): LiquidSurface {
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: "high-performance" });
  if (!gl) return { canvas, gl: null, program: null };
  try {
    gl.getExtension("KHR_parallel_shader_compile");
    const program = gl.createProgram()!;
    for (const [type, source] of [[gl.VERTEX_SHADER, vertexShader], [gl.FRAGMENT_SHADER, fragmentShader]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    // No status query here: asking would wait for the GPU. A shader that fails to compile fails the link, checked on
    // adoption. Flushing hands the commands to the GPU now; buffered, they would wait for that query.
    gl.linkProgram(program);
    gl.flush();
    return { canvas, gl, program };
  } catch {
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return { canvas, gl: null, program: null };
  }
}
