import { expect, test, vi } from "vitest";
import { CloudTransport } from "../../src/CoachAgent/CloudTransport.ts";
import { ProviderError } from "../../src/CoachAgent/Provider.ts";

test("a slow or dropped connection is not being offline", () => {
  const signal = new AbortController().signal;
  // Fetch exposes connection failures as TypeError and timeouts as TimeoutError;
  // navigator.onLine is the browser's explicit offline signal.
  try {
    vi.stubGlobal("navigator", { onLine: true });
    for (const error of [
      new DOMException("timedOut", "TimeoutError"),
      new TypeError("networkConnectionLost"),
      new TypeError("cannotConnectToHost"),
    ]) {
      expect(CloudTransport.transportError(error, signal)).toBeInstanceOf(ProviderError);
      expect(CloudTransport.transportError(error, signal)).not.toMatchObject({ reason: { kind: "offline" } });
    }
    vi.stubGlobal("navigator", { onLine: false });
    for (const error of [new TypeError("notConnectedToInternet"), new TypeError("dataNotAllowed")]) {
      expect(CloudTransport.transportError(error, signal)).toMatchObject({ reason: { kind: "offline" } });
    }
  } finally {
    vi.unstubAllGlobals();
  }
});
