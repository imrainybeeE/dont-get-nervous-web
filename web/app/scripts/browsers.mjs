// Headless Chromium draws WebGL on the CPU unless told otherwise, and the app's 3D surfaces then stall its pages for
// seconds (a sample took 9–13 s to open instead of 0.35 s). Every check launches Chromium on the GPU.
export const gpuArgs = ["--use-angle=metal", "--enable-gpu-rasterization", "--ignore-gpu-blocklist", "--enable-gpu"];

/** Launch options for an engine: Chromium on the GPU, WebKit as it is. */
export function launchOptions(engine, extra = {}) {
  return engine.name() === "chromium" ? { ...extra, args: [...gpuArgs, ...(extra.args ?? [])] } : extra;
}
