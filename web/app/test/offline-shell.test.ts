import { describe, expect, it } from "vitest";
import { anonymousShellRequest, isPublicShellResponse, shellCacheKey } from "../pwa/cache-policy.ts";

const origin = "https://demo.test";
const files = new Set(["/index.html", "/assets/app-123.js", "/assets/font.woff2", "/manifest.webmanifest"]);
const key = (url: string, init?: RequestInit) => shellCacheKey(new Request(new URL(url, origin), init), origin, files);

describe("offline shell privacy", () => {
  it("serves exact build assets only", () => {
    for (const path of files) expect(key(path)).toBe(path);
    for (const path of ["/api", "/assets/unknown.js", "/drive/v3/files", "/assets/app-123.js?token=secret", "/assets/app-123.js?x=1"]) {
      expect(key(path)).toBeUndefined();
    }
  });
  it("never intercepts remote providers or non-GET requests", () => {
    for (const url of ["https://www.googleapis.com/drive/v3/files", "https://openrouter.ai/api/v1/chat/completions", "https://api.anthropic.com/assets/app-123.js"]) {
      expect(key(url)).toBeUndefined();
    }
    expect(key("/assets/app-123.js", { method: "POST" })).toBeUndefined();
    expect(key("/assets/app-123.js", { method: "HEAD" })).toBeUndefined();
  });
  it("bypasses explicit credentials and partial requests", () => {
    for (const headers of [new Headers({ Authorization: "Bearer secret" }), new Headers({ Cookie: "secret=1" }), new Headers({ Range: "bytes=0-1" })]) {
      expect(key("/assets/app-123.js", { headers })).toBeUndefined();
    }
    expect(key("/assets/app-123.js", { credentials: "include" })).toBeUndefined();
  });
  it("maps only root shell navigations to the anonymously cached HTML", () => {
    // Node cannot construct a Request with mode=navigate; the worker receives it from the browser.
    const nav = (path: string) => new Request(new URL(path, origin), { credentials: "include" });
    for (const path of ["/", "/index.html", "/api", "/?token=secret"]) {
      const request = nav(path);
      Object.defineProperty(request, "mode", { value: "navigate" });
      expect(shellCacheKey(request, origin, files)).toBe(path === "/" || path === "/index.html" ? "/index.html" : undefined);
    }
  });
  it("precache fetches omit credentials, reject redirects and bypass HTTP cache", () => {
    const request = anonymousShellRequest("/index.html", origin);
    expect(request.credentials).toBe("omit");
    expect(request.redirect).toBe("error");
    expect(request.cache).toBe("reload");
    expect(() => anonymousShellRequest("https://other.test/index.html", origin)).toThrow();
    expect(() => anonymousShellRequest("/index.html?secret=1", origin)).toThrow();
  });
  it("rejects private, no-store, cookie-bearing and failed responses", () => {
    expect(isPublicShellResponse(new Response("app"))).toBe(true);
    for (const headers of [new Headers({ "Cache-Control": "private" }), new Headers({ "Cache-Control": "public, no-store" }), new Headers({ "Set-Cookie": "secret=1" })]) {
      expect(isPublicShellResponse(new Response("app", { headers }))).toBe(false);
    }
    expect(isPublicShellResponse(new Response("missing", { status: 404 }))).toBe(false);
    expect(isPublicShellResponse(Response.redirect(origin))).toBe(false);
  });
});
