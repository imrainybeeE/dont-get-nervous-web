import { graphemes } from "../Support/Text.ts";
import { abortable, CloudTransport, readChunk } from "./CloudTransport.ts";

export interface SSEEvent {
  event?: string;
  data: string;
}

/** Server-sent events, one line at a time. */
export class SSEParser {
  private event: string | undefined;
  private data: string[] = [];

  /** Feed one line without its line ending. Returns an event when a blank line completes one. */
  feed(line: string): SSEEvent | undefined {
    if (!line) return this.dispatch();
    const characters = graphemes(line);
    if (characters[0] === ":") return undefined;
    const colon = characters.indexOf(":");
    const field = colon < 0 ? line : characters.slice(0, colon).join("");
    let value = colon < 0 ? [] : characters.slice(colon + 1);
    if (value[0] === " ") value = value.slice(1);
    if (field === "event") this.event = value.join("");
    if (field === "data") this.data.push(value.join(""));
    return undefined;
  }

  finish(): SSEEvent | undefined { return this.dispatch(); }

  copy(): SSEParser { return Object.assign(new SSEParser(), this, { data: [...this.data] }); }

  private dispatch(): SSEEvent | undefined {
    const event = this.data.length ? { event: this.event, data: this.data.join("\n") } : undefined;
    this.event = undefined;
    this.data = [];
    return event;
  }
}

/** Frame raw bytes into lines before decoding, so split UTF-8 sequences survive arbitrary fetch chunks. */
export async function forEachSSEEvent(
  bytes: ReadableStream<Uint8Array> | null, body: (event: SSEEvent) => void | Promise<void>, signal: AbortSignal,
): Promise<void> {
  const parser = new SSEParser();
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  const line: number[] = [];
  const dispatch = async (event: SSEEvent) => {
    signal.throwIfAborted();
    await abortable(Promise.resolve(body(event)), signal);
  };
  const flush = () => {
    if (line.at(-1) === 0x0d) line.pop();
    const event = parser.feed(decoder.decode(Uint8Array.from(line)));
    line.length = 0;
    return event;
  };
  const reader = bytes?.getReader();
  if (reader) {
    let ended = false;
    const cancel = () => { void reader.cancel().catch(() => {}); };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      while (true) {
        signal.throwIfAborted();
        const chunk = await readChunk(reader, signal);
        signal.throwIfAborted();
        if (chunk.done) { ended = true; break; }
        for (const byte of chunk.value) {
          if (byte === 0x0a) {
            const event = flush();
            if (event) await dispatch(event);
          } else line.push(byte);
        }
      }
    } catch (error) {
      throw CloudTransport.transportError(error, signal, true);
    } finally {
      signal.removeEventListener("abort", cancel);
      if (!ended) cancel();
      reader.releaseLock();
    }
  }
  signal.throwIfAborted();
  if (line.length) {
    const event = flush();
    if (event) await dispatch(event);
  }
  const event = parser.finish();
  if (event) await dispatch(event);
}
