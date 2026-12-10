import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { matchesShellDigest, shellCacheKey } from "../pwa/cache-policy.ts";

const origin = "https://app.test";
const files = new Set(["/icon-192.png", "/index.html"]);
const key = (request: Request) => shellCacheKey(request, origin, files);

describe("production shell integrity and browser resources", () => {
  it("serves anonymous build icons to ordinary browser image loads, not credentialed fetches", () => {
    const image = (path: string, headers?: HeadersInit) => {
      const request = new Request(origin + path, { mode: "no-cors", credentials: "include", headers });
      Object.defineProperty(request, "destination", { value: "image" });
      return request;
    };
    expect(key(image("/icon-192.png"))).toBe("/icon-192.png");
    expect(key(image("/icon-192.png?secret=1"))).toBeUndefined();
    expect(key(image("/api"))).toBeUndefined();
    expect(key(new Request(origin + "/icon-192.png", { mode: "no-cors", credentials: "include" }))).toBeUndefined();
    const authenticated = image("/icon-192.png");
    authenticated.headers.set("Authorization", "Bearer secret");
    expect(key(authenticated)).toBeUndefined();
  });

  it("requires the expected bytes even for a successful public response", async () => {
    const expected = createHash("sha256").update("release A").digest("hex");
    const response = new Response("release A");
    expect(await matchesShellDigest(response, expected)).toBe(true);
    expect(await response.text()).toBe("release A");
    expect(await matchesShellDigest(new Response("release B"), expected)).toBe(false);
    expect(await matchesShellDigest(new Response("release A", { headers: { "Cache-Control": "private" } }), expected)).toBe(false);
    expect(await matchesShellDigest(new Response("release A"), undefined)).toBe(false);
  });
});
