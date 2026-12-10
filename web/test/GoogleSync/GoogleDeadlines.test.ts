import { afterEach, describe, expect, test, vi } from "vitest";
import { GoogleAuth, Tokens } from "../../src/GoogleSync/GoogleAuth.ts";
import { GoogleDriveRemoteStore } from "../../src/GoogleSync/GoogleDriveRemoteStore.ts";
import { bodyTimeout, GoogleTimeoutError, interactiveTimeout, responseTimeout } from "../../src/GoogleSync/GoogleTransport.ts";
import { FakeIdentity, MemoryTokenStorage, caught, driveFileJSON, tokenResponse, userinfo, Stub } from "./TestSupport.ts";
import { Device } from "../Storage/TestSupport.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const config = { clientID: "test.apps.googleusercontent.com" };
const file = { id: "file", name: "audio", modifiedAt: new Date(), properties: {} };
const accessToken = async () => "fake";
const pending = <T>(): Promise<T> => new Promise(() => {});

describe("Google deadlines", () => {
  test("a hung fetch rejects even if it ignores abort, and another request can proceed", async () => {
    vi.useFakeTimers();
    let firstSignal: AbortSignal | null | undefined;
    let calls = 0;
    const store = new GoogleDriveRemoteStore({
      accessToken,
      fetch: async (_url, init) => {
        if (++calls === 1) {
          firstSignal = init.signal;
          return pending<Response>();
        }
        return new Response('{"files":[]}');
      },
    });
    const result = caught(store.list());
    await vi.advanceTimersByTimeAsync(responseTimeout - 1);
    expect(firstSignal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toMatchObject({ reason: { kind: "network", message: "Google Drive isn't responding, your work is saved on this device." } });
    expect(firstSignal?.aborted).toBe(true);
    expect(calls).toBe(1); // A timed-out write may have landed: do not retry transport timeouts.
    expect(await store.list()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("a Drive timeout releases SyncEngine's database queue for a waiting sync", async () => {
    // Keep fake IndexedDB's task scheduling real; only the network deadline uses fake time.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let started!: () => void;
    const firstRequest = new Promise<void>(resolve => { started = resolve; });
    let calls = 0;
    const store = new GoogleDriveRemoteStore({
      accessToken,
      fetch: async (url) => {
        if (++calls === 1) {
          started();
          return pending<Response>();
        }
        return new Response(url.includes("startPageToken") ? '{"startPageToken":"next"}' : '{"files":[]}');
      },
    });
    const device = await Device.make(store);
    try {
      const first = caught(device.sync.syncNow());
      await firstRequest;
      const waiting = device.sync.syncNow();
      await vi.advanceTimersByTimeAsync(responseTimeout);
      expect(await first).toBeInstanceOf(GoogleTimeoutError);
      expect((await waiting).errors).toBe(0);
      expect(calls).toBeGreaterThan(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      device.container.db.close();
    }
  });

  test("body inactivity aborts and cancels the reader after progress stops", async () => {
    vi.useFakeTimers();
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const cancel = vi.fn();
    const store = new GoogleDriveRemoteStore({
      accessToken,
      fetch: async () => new Response(new ReadableStream<Uint8Array>({
        start(controller) { stream = controller; },
        cancel,
      })),
    });
    const result = caught(store.download(file));
    await vi.advanceTimersByTimeAsync(bodyTimeout - 1);
    stream.enqueue(new Uint8Array([1]));
    await vi.advanceTimersByTimeAsync(bodyTimeout - 1);
    expect(cancel).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toBeInstanceOf(GoogleTimeoutError);
    expect(cancel).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  test("progressing response survives the original response and body deadlines", async () => {
    vi.useFakeTimers();
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const store = new GoogleDriveRemoteStore({
      accessToken,
      fetch: async () => new Response(new ReadableStream<Uint8Array>({
        start(controller) { stream = controller; },
      })),
    });
    const result = store.download(file);
    for (let i = 1; i <= 4; i++) {
      await vi.advanceTimersByTimeAsync(bodyTimeout - 100);
      stream.enqueue(new Uint8Array([i]));
    }
    stream.close();
    expect(await result).toEqual(new Uint8Array([1, 2, 3, 4]));
    expect(vi.getTimerCount()).toBe(0);
  });

  test("slow multipart upload survives while upload bytes are progressing", async () => {
    vi.useFakeTimers();
    const store = new GoogleDriveRemoteStore({
      accessToken,
      fetch: async (_url, init, progress) => {
        expect(init.method).toBe("POST");
        for (let i = 0; i < 3; i++) {
          await new Promise(resolve => setTimeout(resolve, responseTimeout - 100));
          expect(init.signal?.aborted).toBe(false);
          progress?.("upload");
        }
        return new Response(driveFileJSON("uploaded", "audio"));
      },
    });
    const result = store.upload("audio", new Uint8Array([1]), "audio/mp4", {}, undefined);
    await vi.advanceTimersByTimeAsync(3 * responseTimeout);
    expect((await result).id).toBe("uploaded");
    expect(vi.getTimerCount()).toBe(0);
  });

  test("browser multipart transport uses real upload progress and aborts when it stops", async () => {
    vi.useFakeTimers();
    class FakeXHR {
      static readonly HEADERS_RECEIVED = 2;
      readonly upload: { onprogress?: (event: { loaded: number }) => void } = {};
      onabort?: () => void;
      static current: FakeXHR | undefined;
      constructor() { FakeXHR.current = this; }
      open() {}
      setRequestHeader() {}
      send() {}
      abort() { this.onabort?.(); }
    }
    vi.stubGlobal("XMLHttpRequest", FakeXHR);
    const store = new GoogleDriveRemoteStore({ accessToken });
    const result = caught(store.upload("audio", new Uint8Array([1]), "audio/mp4", {}, undefined));
    await vi.advanceTimersByTimeAsync(responseTimeout - 1);
    const xhr = FakeXHR.current;
    expect(xhr).toBeDefined();
    const abort = vi.spyOn(xhr!, "abort");
    xhr?.upload.onprogress?.({ loaded: 1 });
    await vi.advanceTimersByTimeAsync(responseTimeout - 1);
    expect(abort).not.toHaveBeenCalled();
    // Repeating the same byte count is not progress.
    xhr?.upload.onprogress?.({ loaded: 1 });
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toBeInstanceOf(GoogleTimeoutError);
    expect(abort).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  test("caller abort propagates during a fetch that ignores cancellation", async () => {
    vi.useFakeTimers();
    let observed: AbortSignal | null | undefined;
    const store = new GoogleDriveRemoteStore({
      accessToken,
      fetch: async (_url, init) => {
        observed = init.signal;
        return pending<Response>();
      },
    });
    const caller = new AbortController();
    const result = caught(store.list(caller.signal));
    await vi.advanceTimersByTimeAsync(0);
    caller.abort();
    expect(await result).toBe(caller.signal.reason);
    expect(observed?.reason).toBe(caller.signal.reason);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("caller abort during rate-limit backoff prevents another attempt", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn(async () => new Response("", { status: 429 }));
    const store = new GoogleDriveRemoteStore({ accessToken, fetch });
    const caller = new AbortController();
    const result = caught(store.list(caller.signal));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledOnce();
    caller.abort();
    expect(await result).toBe(caller.signal.reason);
    await vi.advanceTimersByTimeAsync(responseTimeout);
    expect(fetch).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  test("silent renewal with no callback times out for all waiters; later renewal works", async () => {
    vi.useFakeTimers();
    const storage = new MemoryTokenStorage();
    await storage.write(Tokens.encode({
      account: { email: "test@example.com" }, sub: "1234", accessToken: "expired",
      expiresAt: new Date(0), sessionID: "session", credentialVersion: "version",
    }));
    const identity = new FakeIdentity();
    const stub = new Stub([userinfo("test@example.com")]);
    const auth = new GoogleAuth({ config, tokenItem: storage, identity: identity.load, fetch: stub.fetch });
    const first = caught(auth.validAccessToken());
    const second = caught(auth.validAccessToken());
    await vi.advanceTimersByTimeAsync(responseTimeout);
    expect(await first).toBeInstanceOf(GoogleTimeoutError);
    expect(await second).toBeInstanceOf(GoogleTimeoutError);
    expect(identity.requests).toHaveLength(1);
    // A late response must not persist credentials or poison the next renewal.
    identity.requests[0]!.respond(tokenResponse("late"));
    await vi.advanceTimersByTimeAsync(1);
    expect(stub.requests).toHaveLength(0);
    identity.enqueue([tokenResponse("renewed")]);
    const next = auth.validAccessToken();
    await vi.advanceTimersByTimeAsync(1);
    expect(await next).toBe("renewed");
    expect(identity.requests).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("a stalled account identity body fails sign-in without saving the grant", async () => {
    vi.useFakeTimers();
    const storage = new MemoryTokenStorage();
    const identity = new FakeIdentity([tokenResponse("grant")]);
    const cancel = vi.fn();
    const auth = new GoogleAuth({
      config, tokenItem: storage, identity: identity.load,
      fetch: async () => new Response(new ReadableStream({ cancel })),
    });
    const result = caught(auth.signIn());
    await vi.advanceTimersByTimeAsync(bodyTimeout + 1);
    expect(await result).toBeInstanceOf(GoogleTimeoutError);
    expect(cancel).toHaveBeenCalledOnce();
    expect(storage.data).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  test("a silent identity script loader and an interactive popup have finite waits", async () => {
    vi.useFakeTimers();
    const storage = new MemoryTokenStorage();
    const unavailable = new GoogleAuth({ config, tokenItem: storage, identity: () => pending() });
    const prepare = caught(unavailable.prepare());
    await vi.advanceTimersByTimeAsync(responseTimeout);
    expect(await prepare).toBeInstanceOf(GoogleTimeoutError);
    const identity = new FakeIdentity();
    const auth = new GoogleAuth({ config, tokenItem: storage, identity: identity.load });
    const signIn = caught(auth.signIn());
    await vi.advanceTimersByTimeAsync(interactiveTimeout);
    expect(await signIn).toBeInstanceOf(GoogleTimeoutError);
    expect(identity.requests).toHaveLength(1);
    expect(storage.data).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });
});
