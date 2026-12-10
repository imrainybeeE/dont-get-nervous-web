import { expect, test } from "vitest";
import { forEachSSEEvent, type SSEEvent } from "../../src/CoachAgent/SSE.ts";
import { byteStream } from "./TestSupport.ts";

test("SSE frames UTF-8, CRLF, comments and multiline data even with one byte per chunk", async () => {
  const events: SSEEvent[] = [];
  const stream = byteStream(": ping\r\nevent: delta\r\ndata: 好🙂\r\ndata:  hi\r\n\r\nid: 4\ndata\ndata: last", 1);
  await forEachSSEEvent(stream, (event) => { events.push(event); }, new AbortController().signal);
  expect(events).toEqual([{ event: "delta", data: "好🙂\n hi" }, { data: "\nlast" }]);
});
