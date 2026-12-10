import { expect, test, vi } from "vitest";
import { Persistence } from "../../src/Storage/index.ts";

test("checks usage, quota and the confirmed Drive fallback", async () => {
  const persisted = vi.fn(async () => false);
  const persistence = new Persistence({persisted, estimate: async () => ({usage: 42, quota: 1000})});
  expect(await persistence.status(false)).toEqual({status: "atRisk", persisted: false, usage: 42, quota: 1000});
  expect(await persistence.status(true)).toMatchObject({status: "synced", persisted: false});
  persisted.mockResolvedValue(true);
  expect(await persistence.status(false)).toMatchObject({status: "protected", persisted: true});
});

test("requests once after a successful save, even when called concurrently", async () => {
  let granted = false;
  const persist = vi.fn(async () => { granted = true; return true; });
  const persistence = new Persistence({persisted: async () => granted, persist});
  expect(await persistence.status(false)).toMatchObject({status: "atRisk"});
  expect(persist).not.toHaveBeenCalled();
  expect(await Promise.all([persistence.afterFirstSave(false), persistence.afterFirstSave(true)]))
    .toEqual([expect.objectContaining({status: "protected"}), expect.objectContaining({status: "protected"})]);
  await persistence.afterFirstSave(false);
  expect(persist).toHaveBeenCalledTimes(1);
});

test("unsupported APIs and independently rejected requests are safe", async () => {
  const unsupported = new Persistence({});
  expect(await unsupported.status(false)).toEqual({status: "unknown", persisted: undefined, usage: undefined, quota: undefined});
  expect(await unsupported.afterFirstSave(false)).toMatchObject({status: "unknown"});
  expect(await unsupported.status(true)).toMatchObject({status: "synced"});
  const denied = new Persistence({
    persisted: async () => false,
    persist: async () => { throw new Error("permission denied"); },
    estimate: async () => { throw new Error("unavailable"); },
  });
  expect(await denied.afterFirstSave(false)).toEqual({status: "atRisk", persisted: false, usage: undefined, quota: undefined});
});

test("a failed recheck cannot erase a confirmed denial or imply an incomplete sync is safe", async () => {
  const persisted = vi.fn(async () => false);
  persisted.mockResolvedValueOnce(false).mockRejectedValue(new Error("browser API unavailable"));
  const persistence = new Persistence({
    persisted,
    persist: async () => { throw new Error("request failed"); },
    estimate: async () => ({usage: -1, quota: Infinity}),
  });
  expect(await persistence.afterFirstSave(false)).toEqual({status: "atRisk", persisted: false, usage: undefined, quota: undefined});
  expect(await persistence.status(false)).toMatchObject({status: "unknown"});
  expect(await persistence.status(true)).toMatchObject({status: "synced"});
});
