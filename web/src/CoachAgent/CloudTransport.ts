import { AsyncStream, type Continuation } from "../Support/AsyncStream.ts";
import type { JSONValue } from "../Support/JSONCoding.ts";
import { trimmingWhitespaces } from "../Support/Text.ts";
import { jsonString, tryParse } from "./JSONValue.ts";
import { badResponse, ProviderError } from "./Provider.ts";

// Browser timers and explicit cancellation give every request a deadline. All values are milliseconds.
export const connectionTimeout = 20_000;
export const inactivityTimeout = 20_000;
export const turnTimeout = 75_000;
// OpenRouter keeps a stalled free model's stream alive with comment pings, so silence is measured in content.
export const silentModelTimeout = 25_000;

const timedOut = () => new ProviderError({ kind: "timeout" });

/** Race even injected operations that ignore cancellation; always observe their eventual rejection. */
export function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => { signal.removeEventListener("abort", abort); reject(signal.reason); };
    signal.addEventListener("abort", abort, { once: true });
    work.then(value => {
      signal.removeEventListener("abort", abort);
      if (signal.aborted) reject(signal.reason);
      else resolve(value);
    }, error => {
      signal.removeEventListener("abort", abort);
      reject(signal.aborted ? signal.reason : error);
    });
    if (signal.aborted) abort();
  });
}

/** Secret stores may throw arbitrary errors. Never forward their raw contents. */
async function readCredential(read: () => string | undefined | Promise<string | undefined>, signal?: AbortSignal): Promise<string | undefined> {
  try {
    signal?.throwIfAborted();
    const pending = Promise.resolve().then(read);
    return await (signal ? abortable(pending, signal) : pending);
  } catch {
    signal?.throwIfAborted();
    throw badResponse("Could not read device AI credentials.");
  }
}

/** One budget for a whole turn, including retries, provider switches and follow-up requests. */
export async function withTurnDeadline<T>(parent: AbortSignal | undefined, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const deadline = new AbortController();
  const signal = parent ? AbortSignal.any([parent, deadline.signal]) : deadline.signal;
  const timer = setTimeout(() => deadline.abort(timedOut()), turnTimeout);
  const clear = () => clearTimeout(timer);
  signal.addEventListener("abort", clear, { once: true });
  try {
    signal.throwIfAborted();
    const result = await work(signal);
    signal.throwIfAborted();
    return result;
  } finally {
    clear();
    signal.removeEventListener("abort", clear);
  }
}

/** A Stop action must settle an already-pending next(), as well as abort the producer. */
class TurnStream<T> extends AsyncStream<T> {
  override [Symbol.asyncIterator](): AsyncIterator<T> {
    const iterator = super[Symbol.asyncIterator]();
    return {
      next: () => iterator.next(),
      return: () => {
        this.continuation.finish();
        return iterator.return?.() ?? Promise.resolve({ done: true, value: undefined });
      },
    };
  }
}

export function makeTurnStream<T>(caller: AbortSignal | undefined, work: (continuation: Continuation<T>, signal: AbortSignal) => Promise<void>): AsyncStream<T> {
  return new TurnStream<T>(continuation => {
    const stopped = new AbortController();
    continuation.onTermination = () => stopped.abort();
    const parent = caller ? AbortSignal.any([caller, stopped.signal]) : stopped.signal;
    queueMicrotask(() => {
      withTurnDeadline(parent, signal => work(continuation, signal)).then(
        () => continuation.finish(),
        error => continuation.finish(error),
      );
    });
  });
}

/** Empty chunks do not reset the inactivity clock. Any nonempty bytes (including SSE pings) do. */
export async function readChunk(reader: ReadableStreamDefaultReader<Uint8Array>, parent: AbortSignal): Promise<ReadableStreamReadResult<Uint8Array>> {
  const deadline = new AbortController();
  const signal = AbortSignal.any([parent, deadline.signal]);
  const timer = setTimeout(() => deadline.abort(timedOut()), inactivityTimeout);
  try {
    while (true) {
      signal.throwIfAborted();
      const chunk = await abortable(reader.read(), signal);
      if (chunk.done || chunk.value.byteLength) return chunk;
    }
  } finally {
    clearTimeout(timer);
  }
}

/** Keep the fetch controller alive after headers, until the body finishes or is cancelled. */
function cancellableBody(body: ReadableStream<Uint8Array>, controller: AbortController, signal: AbortSignal): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let finished = false;
  let onAbort: () => void;
  const release = (cancel: boolean, reason?: unknown) => {
    if (finished) return;
    finished = true;
    signal.removeEventListener("abort", onAbort);
    if (cancel) {
      // A broken transport may never acknowledge cancellation.
      void reader.cancel(reason).catch(() => {});
      controller.abort(reason);
    }
    reader.releaseLock();
  };
  return new ReadableStream<Uint8Array>({
    start(stream) {
      onAbort = () => {
        release(true, signal.reason);
        stream.error(signal.reason);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) onAbort();
    },
    async pull(stream) {
      try {
        const chunk = await reader.read();
        if (finished) return;
        if (chunk.done) {
          release(false);
          stream.close();
        } else stream.enqueue(chunk.value);
      } catch (error) {
        if (finished) return;
        release(true, error);
        stream.error(error);
      }
    },
    cancel(reason) { release(true, reason); },
  }, { highWaterMark: 0 });
}

/** How cloud providers retry rate limits and server errors before giving up. */
export interface RetryPolicy {
  maxRetries: number;
  baseDelay: number;
  maxDelay: number;
  sleep(seconds: number, signal?: AbortSignal): Promise<void>;
}

// A browser timer must explicitly listen for cancellation.
async function sleep(seconds: number, signal?: AbortSignal): Promise<void> {
  let remaining = seconds * 1000;
  do {
    signal?.throwIfAborted();
    const delay = Math.min(remaining, 2_147_483_647);
    await new Promise<void>((resolve, reject) => {
      const abort = () => { clearTimeout(timer); reject(signal?.reason); };
      const timer = setTimeout(() => { signal?.removeEventListener("abort", abort); resolve(); }, delay);
      signal?.addEventListener("abort", abort, { once: true });
    });
    remaining -= delay;
  } while (remaining > 0);
}

export const RetryPolicy = {
  make(options: Partial<RetryPolicy> = {}): RetryPolicy {
    return { maxRetries: 2, baseDelay: 1, maxDelay: 10, sleep, ...options };
  },
  delay(retry: RetryPolicy, attempt: number, retryAfter?: number): number {
    if (retryAfter !== undefined && retryAfter > retry.maxDelay) {
      throw new ProviderError({ kind: "tryAgainLater", retryAfter });
    }
    return Math.max(retryAfter ?? 0, Math.min(retry.baseDelay * 2 ** attempt, retry.maxDelay));
  },
};

export function isRetryable({ reason }: ProviderError): boolean {
  return reason.kind === "rateLimited" || reason.kind === "overloaded" || (reason.kind === "http" && reason.status >= 500);
}

/** Sends the request and returns the streaming body of a 2xx response. Retries what `classify` marks retryable. */
async function openStream(
  endpoint: string | URL, request: RequestInit, fetch: typeof globalThis.fetch, retry: RetryPolicy, signal: AbortSignal,
  classify: (status: number, response: Response, body: string) => ProviderError,
  authorizeRequest?: () => void,
): Promise<ReadableStream<Uint8Array> | null> {
  signal = request.signal ? AbortSignal.any([signal, request.signal]) : signal;
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    let response: Response;
    let received: Response | undefined;
    let body: string;
    const connection = new AbortController();
    const requestSignal = AbortSignal.any([signal, connection.signal]);
    const timer = setTimeout(() => connection.abort(timedOut()), connectionTimeout);
    try {
      // The signal cancels real fetch; the race also bounds a non-cooperative fetch implementation.
      // Recheck immediately before every fetch, including HTTP and stream retries.
      authorizeRequest?.();
      const pending = fetch(endpoint, { ...request, redirect: "error", signal: requestSignal });
      response = await abortable(pending.then(response => {
        received = response;
        if (requestSignal.aborted) void response.body?.cancel().catch(() => {});
        return response;
      }), requestSignal);
      requestSignal.throwIfAborted();
      clearTimeout(timer);
      if (response.ok) return response.body ? cancellableBody(response.body, connection, requestSignal) : null;
      // Error bodies can stall just like successful streams.
      const reader = response.body?.getReader();
      const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
      body = "";
      if (reader) {
        try {
          while (true) {
            const chunk = await readChunk(reader, signal);
            if (chunk.done) break;
            body += decoder.decode(chunk.value, { stream: true });
          }
          body += decoder.decode();
        } finally {
          void reader.cancel().catch(() => {});
          reader.releaseLock();
        }
      }
      connection.abort();
    } catch (error) {
      connection.abort();
      if (received?.body && !received.body.locked) void received.body.cancel().catch(() => {});
      throw transportError(error, signal);
    } finally {
      clearTimeout(timer);
    }
    const error = classify(response.status, response, body);
    if (!isRetryable(error)) throw error;
    const delay = RetryPolicy.delay(retry, attempt, Math.max(retryAfter(error) ?? 0, retryAfter(response) ?? 0));
    if (attempt >= retry.maxRetries) throw error;
    signal.throwIfAborted();
    await abortable(retry.sleep(delay, signal), signal);
  }
}

/** Retry a failed stream only while its output is still invisible to the student. HTTP retries remain in openStream. */
async function readWithRetry<T>(
  open: () => Promise<ReadableStream<Uint8Array> | null>,
  read: (bytes: ReadableStream<Uint8Array> | null, markShown: () => void) => Promise<T>,
  retry: RetryPolicy, signal: AbortSignal,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const bytes = await open();
    let shown = false;
    try {
      return await read(bytes, () => { shown = true; });
    } catch (error) {
      if (!(error instanceof ProviderError) || !isRetryable(error)) throw error;
      const delay = RetryPolicy.delay(retry, attempt, retryAfter(error));
      if (shown || attempt >= retry.maxRetries) throw error;
      signal.throwIfAborted();
      await abortable(retry.sleep(delay, signal), signal);
    }
  }
}

function retryAfter(source: ProviderError | Response): number | undefined {
  if (source instanceof ProviderError) return "retryAfter" in source.reason ? source.reason.retryAfter : undefined;
  return parseRetryAfter(source.headers.get("retry-after"));
}

function parseRetryAfter(header: string | null | undefined): number | undefined {
  const raw = trimmingWhitespaces(header ?? "");
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw)) {
    const value = Number(raw);
    return Number.isFinite(value) && value >= 0 ? value : undefined;
  }
  // Hexadecimal floating-point text is accepted too.
  const hex = /^([+-]?)0x([0-9a-f]*)(?:\.([0-9a-f]*))?(?:p([+-]?\d+))?$/i.exec(raw);
  if (!hex || !(hex[2] || hex[3])) {
    if (!/GMT$/i.test(raw)) return undefined;
    const date = Date.parse(raw);
    return Number.isFinite(date) ? Math.max(0, (date - Date.now()) / 1000) : undefined;
  }
  const fraction = hex[3] ?? "";
  const digits = (hex[2] ?? "") + fraction;
  const mantissa = Number.parseInt(digits, 16);
  const value = (hex[1] === "-" ? -1 : 1) * mantissa * 2 ** (Number(hex[4] ?? 0) - 4 * fraction.length);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** `streaming` is true once the reply has started: losing the network then is a dropped connection, not being offline. */
function transportError(error: unknown, signal: AbortSignal, streaming = false): unknown {
  if (signal.aborted) return signal.reason;
  if (error instanceof DOMException && error.name === "TimeoutError") return timedOut();
  // Fetch hides DNS, CORS and connection failure details. Only an explicit offline hint before the reply is being offline.
  if (error instanceof TypeError || (error instanceof DOMException && (error.name === "NetworkError" || error.name === "AbortError"))) {
    return !streaming && globalThis.navigator?.onLine === false ? new ProviderError({ kind: "offline" }) : new ProviderError({ kind: "connectionLost" });
  }
  return error;
}

/** A reply cut short while the browser is offline is a dropped connection, not the AI's fault. */
export function endedEarly(message: string): ProviderError {
  return globalThis.navigator?.onLine === false ? new ProviderError({ kind: "connectionLost" }) : badResponse(message);
}

export const CloudTransport = { openStream, readWithRetry, readCredential, retryAfter, parseRetryAfter, transportError, endedEarly, jsonBody: tryParse, encode: (body: JSONValue): string => jsonString(body) };

// An AbortSignal does not cancel a nested JS stream iterator automatically.
export async function forEachStreamEvent<Event>(stream: AsyncIterable<Event>, body: (event: Event) => void, signal: AbortSignal): Promise<void> {
  const iterator = stream[Symbol.asyncIterator]();
  try {
    while (true) {
      signal.throwIfAborted();
      const next = await abortable(iterator.next(), signal);
      signal.throwIfAborted();
      if (next.done) return;
      body(next.value);
    }
  } finally {
    // AsyncStream.return aborts its producer synchronously; never wait on a broken iterator.
    void iterator.return?.().catch(() => {});
  }
}
