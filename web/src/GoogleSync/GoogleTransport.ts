// Browser-only deadlines: fetch has no inactivity timeout of its own.
import { RemoteStoreError } from "../Storage/index.ts";

export const responseTimeout = 30_000;
export const bodyTimeout = 15_000;
export const interactiveTimeout = 120_000;

export class GoogleTimeoutError extends RemoteStoreError {
  constructor() {
    super({ kind: "network", message: "Google Drive isn't responding, your work is saved on this device." });
    this.name = "GoogleTimeoutError";
  }
}

// Race cancellation even when an injected transport or GIS callback doesn't honor the signal.
export function abortable<T>(operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return operation();
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return; }
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    const cleanup = () => signal.removeEventListener("abort", abort);
    try {
      operation().then(
        value => { cleanup(); resolve(value); },
        error => { cleanup(); reject(error); },
      );
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

export async function withDeadline<T>(
  operation: (signal: AbortSignal, reset: (milliseconds: number) => void) => Promise<T>,
  milliseconds: number,
  caller?: AbortSignal,
): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort(caller?.reason);
  if (caller?.aborted) abort();
  else caller?.addEventListener("abort", abort, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  const reset = (delay: number) => {
    clearTimeout(timer);
    if (!closed && !controller.signal.aborted) timer = setTimeout(() => controller.abort(new GoogleTimeoutError()), delay);
  };
  reset(milliseconds);
  try {
    return await abortable(() => operation(controller.signal, reset), controller.signal);
  } finally {
    closed = true;
    clearTimeout(timer);
    caller?.removeEventListener("abort", abort);
  }
}

/** Fetch can't expose upload progress. The optional progress callback is used by the browser multipart transport. */
export type Fetch = (url: string, init: RequestInit, progress?: (phase: "upload" | "response") => void) => Promise<Response>;

export async function requestBytes(fetch: Fetch, url: string, init: RequestInit, caller?: AbortSignal): Promise<{ status: number; data: Uint8Array }> {
  return withDeadline(async (signal, reset) => {
    const response = await fetch(url, { ...init, signal }, phase => reset(phase === "upload" ? responseTimeout : bodyTimeout));
    if (signal.aborted) {
      void response.body?.cancel().catch(() => undefined);
      signal.throwIfAborted();
    }
    reset(bodyTimeout);
    if (!response.body) return { status: response.status, data: new Uint8Array() };
    const reader = response.body.getReader();
    const cancel = () => { void reader.cancel().catch(() => undefined); };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        signal.throwIfAborted();
        if (done) break;
        if (value.byteLength === 0) continue;
        reset(bodyTimeout);
        chunks.push(value);
        size += value.byteLength;
      }
      const data = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        data.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return { status: response.status, data };
    } finally {
      signal.removeEventListener("abort", cancel);
      reader.releaseLock();
    }
  }, responseTimeout, caller ?? init.signal ?? undefined);
}

/** XHR exposes real upload byte progress on Safari and Chromium, unlike fetch. Only multipart writes use it. */
export const uploadWithProgress: Fetch = (url, init, progress) => new Promise((resolve, reject) => {
  const xhr = new XMLHttpRequest();
  const signal = init.signal;
  if (signal?.aborted) { reject(signal.reason); return; }
  const abort = () => { xhr.abort(); reject(signal?.reason); };
  const cleanup = () => signal?.removeEventListener("abort", abort);
  let uploaded = 0;
  let downloaded = 0;
  xhr.upload.onprogress = event => {
    if (event.loaded > uploaded) { uploaded = event.loaded; progress?.("upload"); }
  };
  xhr.onreadystatechange = () => {
    if (xhr.readyState === XMLHttpRequest.HEADERS_RECEIVED) progress?.("response");
  };
  xhr.onprogress = event => {
    if (event.loaded > downloaded) { downloaded = event.loaded; progress?.("response"); }
  };
  xhr.onload = () => {
    cleanup();
    try {
      resolve(new Response(xhr.status === 204 || xhr.status === 205 || xhr.status === 304 ? null : xhr.response as ArrayBuffer, { status: xhr.status }));
    } catch {
      reject(new TypeError("Google request failed."));
    }
  };
  xhr.onerror = () => { cleanup(); reject(new TypeError("Google request failed.")); };
  xhr.onabort = () => { cleanup(); reject(signal?.reason ?? new DOMException("Aborted", "AbortError")); };
  try {
    xhr.open(init.method ?? "POST", url);
    xhr.responseType = "arraybuffer";
    new Headers(init.headers).forEach((value, name) => xhr.setRequestHeader(name, value));
    signal?.addEventListener("abort", abort, { once: true });
    xhr.send(init.body as XMLHttpRequestBodyInit | null | undefined);
  } catch (error) {
    cleanup();
    reject(error);
  }
});
