// pdf.js ships no types for its worker module, which FileImport loads only to run pdf.js in this thread.
declare module "pdfjs-dist/legacy/build/pdf.worker.mjs" {
  export const WorkerMessageHandler: unknown;
}
