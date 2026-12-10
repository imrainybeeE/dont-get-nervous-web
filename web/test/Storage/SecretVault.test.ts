import { expect, test } from "vitest";
import { DeviceSecretStore } from "../../src/Storage/index.ts";
import { newUUID } from "../../src/Support/UUID.ts";
import { Device } from "./TestSupport.ts";

test("secret store round trip", async () => {
  const device = await Device.make();
  const service = `dontgetnervous.tests.${newUUID()}`;
  const store = await DeviceSecretStore.open(device.container, service);
  const reopen = () => DeviceSecretStore.open(device.container, service);
  try {
    expect(store.secret("claude")).toBeUndefined();
    store.setSecret("sk-test-123", "claude");
    await store.flush();
    expect(store.secret("claude")).toBe("sk-test-123");
    expect((await reopen()).secret("claude")).toBe("sk-test-123");
    expect(store.secret("gemini")).toBeUndefined();
    store.setSecret("sk-test-456", "claude");
    await store.flush();
    expect(store.secret("claude")).toBe("sk-test-456");
    expect((await reopen()).secret("claude")).toBe("sk-test-456");
    store.setSecret(undefined, "claude");
    await store.flush();
    expect(store.secret("claude")).toBeUndefined();
    expect((await reopen()).secret("claude")).toBeUndefined();
  } finally {
    store.setSecret(undefined, "claude");
    await store.flush();
  }
});
