import { expect, test } from "vitest";
import { ProviderError, ProviderRouter, type ProviderErrorReason, type RouterEvent } from "../../src/CoachAgent/index.ts";
import { collect, FakeProvider, NoTools, reply, TestClock, user } from "./TestSupport.ts";

const turn = (router: ProviderRouter) => collect(router.respond("S", [user("Hi")], [], NoTools));
const answeredBy = (events: RouterEvent[]) => events.flatMap((event) => event.kind === "provider" && event.event.kind === "completed" ? [event.event.message.provider] : []).at(-1);
const changes = (events: RouterEvent[]) => events.filter((event) => event.kind === "providerChanged");
const spendCap = (call: number) => {
  if (call === 0) throw new ProviderError({ kind: "usageExhausted", message: "Spend cap" });
  return reply("back");
};

test("usage exhausted falls back to Gemini for a day", async () => {
  const clock = new TestClock();
  const claude = new FakeProvider("claude", () => { throw new ProviderError({ kind: "usageExhausted", message: "Credit balance too low" }); });
  const gemini = new FakeProvider("gemini");
  const router = new ProviderRouter([claude, gemini], clock.now);
  const first = await turn(router);
  expect(first.error).toBeUndefined();
  expect(answeredBy(first.events)).toBe("gemini");
  expect(changes(first.events).map(({ provider }) => provider)).toEqual(["gemini"]);
  expect(changes(first.events)[0]?.reason).toBe("Claude usage has run out.");
  expect(router.exhaustedUntil.claude).toEqual(new Date(clock.now().getTime() + 24 * 60 * 60 * 1000));
  expect(router.currentProvider).toBe("gemini");
  const second = await turn(router);
  expect(answeredBy(second.events)).toBe("gemini");
  expect(changes(second.events)).toEqual([]);
  expect(claude.calls).toBe(1);
});

test("exhaustion expires after 24 hours", async () => {
  const clock = new TestClock();
  const claude = new FakeProvider("claude", spendCap);
  const router = new ProviderRouter([claude, new FakeProvider("gemini")], clock.now);
  await turn(router);
  clock.advance(24 * 60 * 60 - 1);
  expect(answeredBy((await turn(router)).events)).toBe("gemini");
  clock.advance(2);
  const { events } = await turn(router);
  expect(answeredBy(events)).toBe("claude");
  expect(events).toContainEqual({ kind: "providerChanged", provider: "claude", reason: "Claude is available again." });
  expect(router.exhaustedUntil.claude).toBeUndefined();
});

test("reset exhaustion tries Claude again", async () => {
  const claude = new FakeProvider("claude", spendCap);
  const router = new ProviderRouter([claude, new FakeProvider("gemini")]);
  await turn(router);
  router.resetExhaustion();
  expect(answeredBy((await turn(router)).events)).toBe("claude");
});

test("being offline ends the turn without trying another provider", async () => {
  const claude = new FakeProvider("claude", () => { throw new ProviderError({ kind: "offline" }); });
  const gemini = new FakeProvider("gemini");
  const router = new ProviderRouter([claude, gemini]);
  expect((await turn(router)).error).toMatchObject({ reason: { kind: "offline" } });
  expect(gemini.calls).toBe(0);
  expect(router.exhaustedUntil).toEqual({});
  await turn(router);
  expect(claude.calls).toBe(2);
});

test("a busy provider fails the turn instead of switching", async () => {
  const reasons: ProviderErrorReason[] = [{ kind: "rateLimited", retryAfter: 5 }, { kind: "overloaded" }, { kind: "http", status: 500, message: "boom" }];
  for (const reason of reasons) {
    const error = new ProviderError(reason);
    const gemini = new FakeProvider("gemini");
    const router = new ProviderRouter([new FakeProvider("claude", () => { throw error; }), gemini]);
    expect((await turn(router)).error).toBe(error);
    expect(gemini.calls).toBe(0);
    expect(router.exhaustedUntil).toEqual({});
  }
});

test("invalid key and refusal are surfaced", async () => {
  const reasons: ProviderErrorReason[] = [{ kind: "invalidKey" }, { kind: "refused", message: "No" }];
  for (const reason of reasons) {
    const error = new ProviderError(reason);
    const gemini = new FakeProvider("gemini");
    const router = new ProviderRouter([new FakeProvider("claude", () => { throw error; }), gemini]);
    expect((await turn(router)).error).toBe(error);
    expect(gemini.calls).toBe(0);
  }
});

test("nothing available", async () => {
  const withoutKeys = new ProviderRouter([new FakeProvider("claude", undefined, "missingKey"), new FakeProvider("gemini", undefined, "missingKey")]);
  expect((await turn(withoutKeys)).error).toMatchObject({ reason: { kind: "missingKey" } });
  expect((await turn(new ProviderRouter([]))).error).toMatchObject({ reason: { kind: "noneEnabled" } });
});

test("a key removed after availability was checked is skipped", async () => {
  const removed = new FakeProvider("openRouter", () => { throw new ProviderError({ kind: "missingKey" }); });
  const claude = new FakeProvider("claude");
  const router = new ProviderRouter([removed, claude]);
  const result = await turn(router);
  expect(result.error).toBeUndefined();
  expect(answeredBy(result.events)).toBe("claude");
  expect(changes(result.events)[0]?.reason).toBe("OpenRouter has no API key.");
  expect(router.exhaustedUntil).toEqual({});
});
