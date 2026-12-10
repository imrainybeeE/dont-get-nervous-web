import { RemoteStoreError, type RemoteChanges, type RemoteFile, type RemoteStore } from "../Storage/index.ts";
import {
  asArray,
  asBool,
  asObject,
  asString,
  encodeJSON,
  optionalField,
  requiredField,
  type JSONObject,
  type JSONValue,
} from "../Support/JSONCoding.ts";
import { newUUID } from "../Support/UUID.ts";
import type { GoogleAccount, GoogleAuth } from "./GoogleAuth.ts";
import { interactiveTimeout, requestBytes, responseTimeout, uploadWithProgress, withDeadline, type Fetch } from "./GoogleTransport.ts";

export type { Fetch } from "./GoogleTransport.ts";

interface DriveRequest {
  url: string;
  method: "GET" | "POST" | "PATCH" | "DELETE";
  headers: Record<string, string>;
  body?: Uint8Array<ArrayBuffer>;
}

/** The sync space on Google Drive: the hidden app-data folder, through the Drive v3 REST API.
 *  Record properties travel as the files' `appProperties`, which only this app (this Google Cloud project
 *  app too) can read. */
export class GoogleDriveRemoteStore implements RemoteStore {
  static readonly apiBase = "https://www.googleapis.com/drive/v3/";
  static readonly uploadBase = "https://www.googleapis.com/upload/drive/v3/";
  static readonly fileFields = "id,name,modifiedTime,size,appProperties";
  /** Retries after a rate-limit answer, waiting about 1, 2 and 4 seconds. */
  static readonly maxRetries = 3;

  private readonly accessToken: (signal?: AbortSignal) => Promise<string>;
  private readonly invalidateToken: () => Promise<void> | void;
  private readonly checkGeneration: (() => Promise<void>) | undefined;
  private readonly fetch: Fetch;
  private readonly uploadFetch: Fetch;
  private readonly sleep: (seconds: number, signal?: AbortSignal) => Promise<void>;

  /** `invalidateToken` is called once after Drive answers 401, so the next `accessToken()` renews. */
  constructor(options: {
    accessToken: (signal?: AbortSignal) => Promise<string>;
    invalidateToken?: () => Promise<void> | void;
    checkGeneration?: () => Promise<void>;
    fetch?: Fetch;
    uploadFetch?: Fetch;
    sleep?: (seconds: number, signal?: AbortSignal) => Promise<void>;
  }) {
    this.accessToken = options.accessToken;
    this.invalidateToken = options.invalidateToken ?? (() => {});
    this.checkGeneration = options.checkGeneration;
    this.fetch = options.fetch ?? ((url, init) => globalThis.fetch(url, init));
    this.uploadFetch = options.uploadFetch ?? options.fetch ??
      (typeof XMLHttpRequest === "undefined" ? this.fetch : uploadWithProgress);
    this.sleep = options.sleep ?? ((seconds, signal) => new Promise((resolve, reject) => {
      const abort = () => { clearTimeout(timer); reject(signal?.reason); };
      const timer = setTimeout(() => { signal?.removeEventListener("abort", abort); resolve(); }, seconds * 1000);
      signal?.addEventListener("abort", abort, { once: true });
    }));
  }

  /** A store for the account signed in now, and that account (pass its email to `SyncEngine` as `accountID`).
   *  Once the user signs out or into another account, the store throws `RemoteStoreError.notSignedIn`, so a sync
   *  started for one account never finishes against another. Make a new store and `SyncEngine` after each sign-in. */
  static async forCurrentAccount(auth: GoogleAuth, fetch?: Fetch, uploadFetch?: Fetch): Promise<{ store: GoogleDriveRemoteStore; account: GoogleAccount }> {
    const signIn = await auth.currentSignIn();
    const generation = signIn.generation;
    const store = new GoogleDriveRemoteStore({
      accessToken: signal => auth.validAccessTokenForGeneration(generation, signal),
      invalidateToken: () => auth.invalidateAccessTokenForGeneration(generation),
      checkGeneration: () => auth.checkGeneration(generation),
      fetch,
      uploadFetch,
    });
    return { store, account: signIn.account };
  }

  async list(signal?: AbortSignal): Promise<RemoteFile[]> {
    const files: RemoteFile[] = [];
    let pageToken: string | undefined;
    do {
      const query: [string, string][] = [
        ["spaces", "appDataFolder"],
        ["pageSize", "1000"],
        ["fields", `nextPageToken,files(${GoogleDriveRemoteStore.fileFields})`],
      ];
      if (pageToken !== undefined) query.push(["pageToken", pageToken]);
      const page = await this.get(FileList.decode, "files", query, signal);
      files.push(...page.files.map(DriveFile.remoteFile));
      pageToken = page.nextPageToken;
    } while (pageToken !== undefined);
    return files;
  }

  /** With no token: a fresh start token, then every file (taken in that order, so nothing changed in between is missed). */
  async changes(since: string | undefined, signal?: AbortSignal): Promise<RemoteChanges> {
    if (since === undefined) {
      const start = await this.get(StartPageToken.decode, "changes/startPageToken", [], signal);
      return { changed: await this.list(signal), removedIDs: [], nextToken: start.startPageToken };
    }
    // A file ID maps to its latest state: the file, or undefined once removed.
    const latest = new Map<string, RemoteFile | undefined>();
    let pageToken = since;
    for (;;) {
      const page = await this.get(ChangeList.decode, "changes", [
        ["pageToken", pageToken],
        ["spaces", "appDataFolder"],
        ["includeRemoved", "true"],
        ["pageSize", "1000"],
        ["fields", `nextPageToken,newStartPageToken,changes(fileId,removed,file(${GoogleDriveRemoteStore.fileFields},trashed))`],
      ], signal);
      for (const change of page.changes) {
        // A Map keeps first-insertion order.
        if (change.removed === true || change.file === undefined || change.file.trashed === true) {
          latest.set(change.fileId, undefined);
        } else {
          latest.set(change.fileId, DriveFile.remoteFile(change.file));
        }
      }
      if (page.nextPageToken !== undefined) {
        pageToken = page.nextPageToken;
        continue;
      }
      if (page.newStartPageToken === undefined) {
        throw new RemoteStoreError({ kind: "server", status: 200, message: "The changes list ended without a new start token." });
      }
      const entries = [...latest];
      return {
        changed: entries.flatMap(([, file]) => (file ? [file] : [])),
        removedIDs: entries.flatMap(([id, file]) => (file ? [] : [id])),
        nextToken: page.newStartPageToken,
      };
    }
  }

  async metadata(id: string, signal?: AbortSignal): Promise<RemoteFile | undefined> {
    try {
      const file = await this.get(DriveFile.decode, `files/${pathSegment(id)}`, [["fields", GoogleDriveRemoteStore.fileFields + ",trashed"]], signal);
      return file.trashed === true ? undefined : DriveFile.remoteFile(file);
    } catch (error) {
      if (error instanceof RemoteStoreError && error.reason.kind === "notFound") return undefined;
      throw error;
    }
  }

  async download(file: RemoteFile, signal?: AbortSignal): Promise<Uint8Array> {
    return this.send(this.request(GoogleDriveRemoteStore.apiBase, `files/${pathSegment(file.id)}`, [["alt", "media"]]), signal);
  }

  async upload(
    name: string,
    data: Uint8Array,
    mimeType: string,
    properties: Record<string, string>,
    existing: RemoteFile | undefined,
    signal?: AbortSignal,
  ): Promise<RemoteFile> {
    const metadata: JSONObject = { name, appProperties: { ...properties } };
    // Only on create; Drive doesn't take `parents` on update.
    if (existing === undefined) metadata.parents = ["appDataFolder"];
    const boundary = `dontgetnervous-${newUUID()}`;
    const path = existing ? `files/${pathSegment(existing.id)}` : "files";
    const request = this.request(GoogleDriveRemoteStore.uploadBase, path, [
      ["uploadType", "multipart"],
      ["fields", GoogleDriveRemoteStore.fileFields],
    ]);
    request.method = existing === undefined ? "POST" : "PATCH";
    request.body = GoogleDriveRemoteStore.multipartBody(encodeMetadata(metadata), data, mimeType, boundary);
    request.headers["Content-Type"] = `multipart/related; boundary=${boundary}`;
    // fetch forbids setting Content-Length and sends the right value itself.
    return DriveFile.remoteFile(decode(DriveFile.decode, await this.send(request, signal)));
  }

  async delete(file: RemoteFile, signal?: AbortSignal): Promise<void> {
    const request = this.request(GoogleDriveRemoteStore.apiBase, `files/${pathSegment(file.id)}`, []);
    request.method = "DELETE";
    await this.send(request, signal);
  }

  // Requests

  /** Drive's multipart/related upload: the JSON metadata part first, then the media part. */
  static multipartBody(metadata: Uint8Array, media: Uint8Array, mimeType: string, boundary: string): Uint8Array<ArrayBuffer> {
    const encoder = new TextEncoder();
    const parts = [
      encoder.encode(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`),
      metadata,
      encoder.encode(`\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`),
      media,
      encoder.encode(`\r\n--${boundary}--`),
    ];
    const body = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
    let offset = 0;
    for (const part of parts) {
      body.set(part, offset);
      offset += part.length;
    }
    return body;
  }

  private async get<T>(read: (value: JSONValue) => T, path: string, query: [string, string][], signal?: AbortSignal): Promise<T> {
    return decode(read, await this.send(this.request(GoogleDriveRemoteStore.apiBase, path, query), signal));
  }

  private request(base: string, path: string, query: [string, string][]): DriveRequest {
    let url = base + path;
    if (query.length > 0) url += "?" + query.map(([name, value]) => `${name}=${percentEncode(value)}`).join("&");
    return { url, method: "GET", headers: {} };
  }

  /** Sends with a fresh access token. 401 renews the token once; rate limits back off and retry; other failures map
   *  to `RemoteStoreError`. */
  private async send(request: DriveRequest, signal?: AbortSignal): Promise<Uint8Array> {
    let refreshedToken = false;
    let retries = 0;
    for (;;) {
      const token = await withDeadline(tokenSignal => this.accessToken(tokenSignal), interactiveTimeout, signal);
      const headers = { ...request.headers, Authorization: `Bearer ${token}` };
      let status: number;
      let data: Uint8Array;
      try {
        ({ status, data } = await requestBytes(request.body ? this.uploadFetch : this.fetch, request.url,
          { method: request.method, headers, body: request.body }, signal));
      } catch (error) {
        signal?.throwIfAborted();
        await withDeadline(async () => { await this.checkGeneration?.(); }, responseTimeout, signal);
        // fetch rejects with a TypeError when the network fails; its message is not passed on.
        if (error instanceof TypeError) throw new RemoteStoreError({ kind: "network", message: "Couldn't reach Drive." });
        throw error;
      }
      await withDeadline(async () => { await this.checkGeneration?.(); }, responseTimeout, signal);
      if (status >= 200 && status < 300) return data;

      const problem = DriveProblem.parse(status, data);
      if (status === 401 && !refreshedToken) {
        refreshedToken = true;
        await withDeadline(async () => { await this.invalidateToken(); }, responseTimeout, signal);
        continue;
      }
      if (status === 401) throw new RemoteStoreError({ kind: "unauthorized" });
      if (status === 403 && problem.reason === "storageQuotaExceeded") throw new RemoteStoreError({ kind: "quotaExceeded" });
      if ((status === 429 || (status === 403 && DriveProblem.isRateLimit(problem))) && retries < GoogleDriveRemoteStore.maxRetries) {
        await withDeadline(sleepSignal => this.sleep(2 ** retries + Math.random(), sleepSignal), responseTimeout, signal);
        retries += 1;
        continue;
      }
      if (status === 404) throw new RemoteStoreError({ kind: "notFound" });
      throw new RemoteStoreError({ kind: "server", status, message: token ? problem.message.replaceAll(token, "[redacted]") : localizedStatus(status) });
    }
  }
}

function decode<T>(read: (value: JSONValue) => T, data: Uint8Array): T {
  try {
    const value: JSONValue = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data));
    return read(value);
  } catch {
    throw new RemoteStoreError({ kind: "server", status: 200, message: "Unexpected response from Drive." });
  }
}

/** The upload metadata as JSON, with sorted keys and unescaped slashes. */
function encodeMetadata(metadata: JSONObject): Uint8Array {
  return new TextEncoder().encode(encodeJSON(metadata).replaceAll("\\/", "/"));
}

const unreserved = /[A-Za-z0-9\-._~]/;

/** Percent-encodes everything outside RFC 3986's unreserved characters, as `GoogleAuth.percentEncode` does. */
export function percentEncode(value: string): string {
  let encoded = "";
  for (const character of value) {
    if (unreserved.test(character)) {
      encoded += character;
    } else {
      for (const byte of new TextEncoder().encode(character)) encoded += `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
    }
  }
  return encoded;
}

function pathSegment(id: string): string {
  return percentEncode(id);
}

// Drive JSON

interface DriveFile {
  id: string;
  name?: string | undefined;
  modifiedTime?: string | undefined;
  size?: string | undefined;
  appProperties?: Record<string, string> | undefined;
  trashed?: boolean | undefined;
}

function decodeStringMap(value: JSONValue, path: string): Record<string, string> {
  const object = asObject(value, path);
  return Object.fromEntries(Object.entries(object).map(([key, item]) => [key, asString(item, `${path}.${key}`)]));
}

const DriveFile = {
  decode(value: JSONValue, path = ""): DriveFile {
    const object = asObject(value, path);
    return {
      id: requiredField(object, "id", asString, path),
      name: optionalField(object, "name", asString, path),
      modifiedTime: optionalField(object, "modifiedTime", asString, path),
      size: optionalField(object, "size", asString, path),
      appProperties: optionalField(object, "appProperties", decodeStringMap, path),
      trashed: optionalField(object, "trashed", asBool, path),
    };
  },

  remoteFile(file: DriveFile): RemoteFile {
    const modifiedAt = file.modifiedTime === undefined ? undefined : DriveFile.parseTime(file.modifiedTime);
    if (file.name === undefined || modifiedAt === undefined) {
      throw new RemoteStoreError({ kind: "server", status: 200, message: `Drive returned file ${file.id} without its name or modified time.` });
    }
    // An optional sign and digits only.
    const parsed = file.size !== undefined && /^[+-]?\d+$/.test(file.size) ? Number(file.size) : undefined;
    const size = parsed !== undefined && Number.isSafeInteger(parsed) ? parsed : undefined;
    return { id: file.id, name: file.name, modifiedAt, size, properties: file.appProperties ?? {} };
  },

  /** ISO 8601 with or without fractional seconds. */
  parseTime(text: string): Date | undefined {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})$/.test(text)) return undefined;
    const time = Date.parse(text);
    return Number.isNaN(time) ? undefined : new Date(time);
  },
};

interface FileList {
  files: DriveFile[];
  nextPageToken?: string | undefined;
}

const FileList = {
  decode(value: JSONValue): FileList {
    const object = asObject(value);
    return {
      files: requiredField(object, "files", (files, path) => asArray(files, path).map((file, i) => DriveFile.decode(file, `${path}.${i}`))),
      nextPageToken: optionalField(object, "nextPageToken", asString),
    };
  },
};

interface StartPageToken {
  startPageToken: string;
}

const StartPageToken = {
  decode(value: JSONValue): StartPageToken {
    return { startPageToken: requiredField(asObject(value), "startPageToken", asString) };
  },
};

interface Change {
  fileId: string;
  removed?: boolean | undefined;
  file?: DriveFile | undefined;
}

interface ChangeList {
  changes: Change[];
  nextPageToken?: string | undefined;
  newStartPageToken?: string | undefined;
}

const ChangeList = {
  decode(value: JSONValue): ChangeList {
    const object = asObject(value);
    const decodeChange = (change: JSONValue, path: string): Change => {
      const item = asObject(change, path);
      return {
        fileId: requiredField(item, "fileId", asString, path),
        removed: optionalField(item, "removed", asBool, path),
        file: optionalField(item, "file", DriveFile.decode, path),
      };
    };
    return {
      changes: requiredField(object, "changes", (changes, path) => asArray(changes, path).map((c, i) => decodeChange(c, `${path}.${i}`))),
      nextPageToken: optionalField(object, "nextPageToken", asString),
      newStartPageToken: optionalField(object, "newStartPageToken", asString),
    };
  },
};

/** Drive's error body: `{"error": {"code", "message", "errors": [{"reason"}]}}`. */
interface DriveProblem {
  reason?: string | undefined;
  message: string;
}

const DriveProblem = {
  parse(status: number, body: Uint8Array): DriveProblem {
    let reason: string | undefined;
    let message: string | undefined;
    try {
      const error = asObject(asObject(JSON.parse(new TextDecoder().decode(body))).error);
      message = optionalField(error, "message", asString);
      const first = optionalField(error, "errors", asArray)?.[0];
      reason = first === undefined ? undefined : optionalField(asObject(first), "reason", asString);
    } catch {
      // Anything unexpected leaves both unset.
      reason = undefined;
      message = undefined;
    }
    return { reason, message: message ?? localizedStatus(status) };
  },

  isRateLimit(problem: DriveProblem): boolean {
    return problem.reason === "rateLimitExceeded" || problem.reason === "userRateLimitExceeded";
  },
};

/** The standard HTTP reason phrase for the statuses Drive answers with. */
function localizedStatus(status: number): string {
  const known: Record<number, string> = {
    400: "bad request",
    401: "unauthorized",
    403: "forbidden",
    404: "not found",
    408: "request timed out",
    409: "conflict",
    410: "no longer exists",
    412: "precondition failed",
    413: "request too large",
    429: "too many requests",
    500: "internal server error",
    501: "unimplemented",
    502: "bad gateway",
    503: "service unavailable",
    504: "gateway timed out",
  };
  return known[status] ?? (status >= 500 ? "server error" : status >= 400 ? "client error" : status >= 300 ? "redirected" : "success");
}
