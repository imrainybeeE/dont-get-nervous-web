// A JS Date has whole milliseconds; wire dates keep finer precision.
import { afterEach, expect, test, vi } from "vitest";
import { ChatMessage } from "../../src/CoachAgent/index.ts";
import { Device } from "./TestSupport.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test("messages made in the same millisecond reload in the order they were made", async () => {
  const d = await Device.make();
  const { script } = await d.scripts.create({ title: "Synthetic", body: "Hello world." });
  const thread = await d.chat.createThread(script.id, "Synthetic");
  // Ids sort against creation order, so an order that fell back to the key would reverse them.
  const ids = ["00000000-0000-4000-8000-000000000009", "00000000-0000-4000-8000-000000000005", "00000000-0000-4000-8000-000000000001"];
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-11T00:00:00.000Z") });
  vi.spyOn(performance, "now").mockReturnValue(performance.now());
  const messages = ids.map((id) => ChatMessage.make({ id, role: "user", parts: [{ kind: "text", text: id }] }));
  vi.useRealTimers();
  for (const message of messages) await d.chat.append(message, thread.id);
  expect((await d.chat.messages(thread.id)).map((m) => m.id)).toEqual(ids);
});
