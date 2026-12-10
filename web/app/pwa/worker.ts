/// <reference lib="webworker" />
import { anonymousShellRequest, matchesShellDigest, shellCacheKey } from "./cache-policy.ts";

declare const __DGN_BUILD__: { version: string; files: string[]; digests: Record<string, string> };
const sw = globalThis as unknown as ServiceWorkerGlobalScope;
const prefix = "dgn-app-shell-";
const cacheName = prefix + __DGN_BUILD__.version;
const files = new Set(__DGN_BUILD__.files);
/** Fetches one shell file. Cloudflare Pages and Netlify answer /index.html with
 *  a redirect to /, and shell requests refuse redirects, so the shell document
 *  falls back to / only when the host redirects. */
async function fetchShell(path: string, signal?: AbortSignal): Promise<Response> {
  const request = anonymousShellRequest(path, sw.location.origin);
  if (path !== "/index.html") return fetch(request, { signal });
  const probe = await fetch(new Request(request, { redirect: "manual" }), { signal });
  return probe.type === "opaqueredirect" ? fetch(anonymousShellRequest("/", sw.location.origin), { signal }) : probe;
}

async function precacheResponse(path: string): Promise<Response> {
  // A connection can fail after fetch resolves, while reading the body for
  // its digest. Start a fresh anonymous request for either transport failure.
  const delays = [150, 400];
  for (let attempt = 0; ; attempt++) {
    const controller = new AbortController();
    try {
      const response = await fetchShell(path, controller.signal);
      if (!await matchesShellDigest(response, __DGN_BUILD__.digests[path])) {
        throw new Error("Cannot precache " + path);
      }
      return response;
    } catch (error) {
      controller.abort();
      // Wrong bytes or an unacceptable response are not transient errors.
      if (!(error instanceof TypeError) || attempt >= delays.length) throw error;
      await new Promise<void>(resolve => setTimeout(resolve, delays[attempt]));
    }
  }
}

sw.addEventListener("install", event => {
  event.waitUntil((async () => {
    // Reject a mixed deployment before downloading large OCR assets or
    // opening a cache. A wrong index can never belong to this release.
    const indexRequest = anonymousShellRequest("/index.html", sw.location.origin);
    const indexResponse = await precacheResponse("/index.html");
    const cache = await caches.open(cacheName);
    try {
      await cache.put(indexRequest, indexResponse);
      // WebKit intermittently loses large HTTPS response bodies when many
      // precache reads run in parallel. Complete the digest and cache write
      // before opening another response. Keep the install atomic so first-use
      // OCR and PDF import are available as soon as the worker takes control.
      for (const path of files) {
        if (path === "/index.html") continue;
        const request = anonymousShellRequest(path, sw.location.origin);
        const response = await precacheResponse(path);
        await cache.put(request, response);
      }
    } catch (error) {
      await caches.delete(cacheName);
      throw error;
    }
    // An update must wait until all old clients close or explicitly approve it.
  })());
});

sw.addEventListener("activate", event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith(prefix) && name !== cacheName) await caches.delete(name);
    }
    await sw.clients.claim();
  })());
});

sw.addEventListener("fetch", event => {
  const key = shellCacheKey(event.request, sw.location.origin, files);
  if (!key) return;
  event.respondWith((async () => {
    try {
      const cache = await caches.open(cacheName);
      const cached = await cache.match(new URL(key, sw.location.origin).href, { ignoreVary: true });
      if (cached) {
        // Same-origin scripts can replace a cache entry at any time. Hash
        // this response, not a previously verified URL, before releasing it.
        // This also covers OCR worker scripts, WASM and model data.
        if (await matchesShellDigest(cached, __DGN_BUILD__.digests[key])) return cached;
        console.warn("App shell cache integrity check failed.");
      }
    } catch {
      console.warn("App shell cache could not be verified.");
    }
    // A browser may evict cached entries. Never substitute a newer shell
    // for the active version; only recover the exact build bytes.
    try {
      const response = await fetchShell(key);
      if (await matchesShellDigest(response, __DGN_BUILD__.digests[key])) return response;
    } catch { /* Offline or the original deployment is gone. */ }
    return new Response("App integrity check failed or the required files are unavailable. Reconnect and reload the app.", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
    });
  })());
});

sw.addEventListener("message", event => {
  if (event.data !== "DGN_ACTIVATE_UPDATE") return;
  event.waitUntil((async () => {
    const source = event.source;
    const clients = (await sw.clients.matchAll({ type: "window", includeUncontrolled: true }))
      .filter(client => client.url.startsWith(sw.registration.scope));
    // Do not take over another tab which may be rehearsing or editing.
    if (!source || !("id" in source) || clients.some(client => client.id !== source.id)) {
      event.ports[0]?.postMessage("DGN_OTHER_WINDOWS");
      return;
    }
    await sw.skipWaiting();
  })());
});
