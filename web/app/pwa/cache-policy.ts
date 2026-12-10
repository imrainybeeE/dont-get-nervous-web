/** Only build-owned URLs are served from Cache Storage. Never write runtime responses. */
export function shellCacheKey(request: Request, origin: string, files: ReadonlySet<string>): string | undefined {
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== origin || url.username || url.password ||
      url.search || request.headers.has("Authorization") || request.headers.has("Cookie") ||
      request.headers.has("Range")) return undefined;
  // Browsers send navigations with credentials=include. The cached HTML was
  // fetched anonymously at install, and only the two shell URLs are eligible.
  if (request.mode === "navigate") {
    return url.pathname === "/" || url.pathname === "/index.html" ? "/index.html" : undefined;
  }
  // Ordinary <img>, favicon and stylesheet loads use no-cors/include.
  // Unlike fetch(), browser-created subresource requests have a destination.
  // They may read only the exact anonymous, build-owned responses below.
  if (request.credentials === "include" &&
      !(request.mode === "no-cors" && ["image", "style", "script", "font", "manifest"].includes(request.destination))) return undefined;
  return files.has(url.pathname) ? url.pathname : undefined;
}

export function anonymousShellRequest(path: string, origin: string): Request {
  const url = new URL(path, origin);
  if (url.origin !== origin || url.search || url.username || url.password) throw new Error("Invalid shell URL");
  return new Request(url, { credentials: "omit", cache: "reload", redirect: "error" });
}

export function isPublicShellResponse(response: Response): boolean {
  return response.ok && response.status === 200 && !response.redirected &&
    (response.type === "basic" || response.type === "default") &&
    !/\b(?:private|no-store)\b/i.test(response.headers.get("Cache-Control") ?? "") &&
    !response.headers.has("Set-Cookie");
}

/** A 200 may be a fallback page or a file from a different deployment. */
export async function matchesShellDigest(response: Response, expected: string | undefined): Promise<boolean> {
  if (!expected || !isPublicShellResponse(response)) return false;
  const bytes = await response.clone().arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("") === expected;
}
