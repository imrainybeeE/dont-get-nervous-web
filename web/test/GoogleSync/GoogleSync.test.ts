import { describe, expect, test } from "vitest";
import { GoogleAuth, GoogleAuthError, Tokens } from "../../src/GoogleSync/GoogleAuth.ts";
import type { GoogleAuthConfig } from "../../src/GoogleSync/GoogleAuthConfig.ts";
import { GoogleDriveRemoteStore } from "../../src/GoogleSync/GoogleDriveRemoteStore.ts";
import type { RemoteFile } from "../../src/Storage/index.ts";
import {
  FakeIdentity,
  MemoryTokenStorage,
  Stub,
  StubResponse,
  TestClock,
  bodyText,
  caught,
  driveFileJSON,
  expectRemoteStoreError,
  queryItems,
  settle,
  tokenResponse,
  userinfo,
  type IdentityAnswer,
} from "./TestSupport.ts";

const config: GoogleAuthConfig = { clientID: "123-abc.apps.googleusercontent.com" };

function expectAuthError(error: unknown, reason: GoogleAuthError["reason"]): void {
  expect(error).toBeInstanceOf(GoogleAuthError);
  expect((error as GoogleAuthError).reason).toEqual(reason);
}

function stored(storage: MemoryTokenStorage): Tokens {
  expect(storage.data).toBeDefined();
  return Tokens.decode(storage.data as Uint8Array);
}

function makeAuth(options: { stub?: Stub; identity?: FakeIdentity; storage?: MemoryTokenStorage; clock?: TestClock } = {}) {
  const stub = options.stub ?? new Stub();
  const identity = options.identity ?? new FakeIdentity();
  const storage = options.storage ?? new MemoryTokenStorage();
  const clock = options.clock ?? new TestClock();
  const auth = new GoogleAuth({ config, tokenItem: storage, fetch: stub.fetch, identity: identity.load, now: () => clock.now });
  return { auth, stub, identity, storage, clock };
}

async function signedIn() {
  const setup = makeAuth({ stub: new Stub([userinfo("s@example.com")]), identity: new FakeIdentity([tokenResponse("access-1")]) });
  await setup.auth.signIn();
  return setup;
}

describe("GoogleSync", () => {
  // OAuth (token model)

  describe("Auth", () => {
    // Replaces pkceMatchesRFC7636 and authorizationURLParameters: the token model has no PKCE or authorization URL.
    test("sign-in asks Google Identity Services for the app-data scope with the account chooser", async () => {
      const { auth, identity } = makeAuth({ stub: new Stub([userinfo("s@example.com")]), identity: new FakeIdentity([tokenResponse("access-1")]) });
      await auth.signIn();
      expect(identity.requests).toHaveLength(1);
      const request = identity.requests[0]!;
      expect(request.config.client_id).toBe("123-abc.apps.googleusercontent.com");
      expect(request.config.scope).toBe("https://www.googleapis.com/auth/drive.appdata openid email");
      expect(typeof request.config.callback).toBe("function");
      expect(typeof request.config.error_callback).toBe("function");
      expect(Object.keys(request.config).sort()).toEqual(["callback", "client_id", "error_callback", "scope"]);
      expect(request.override).toEqual({ prompt: "select_account" });
    });

    // Replaces signInExchangesTheCodeAndKeepsTokens.
    test("sign-in looks up the account's email and keeps the token", async () => {
      const stub = new Stub([userinfo("student@example.com")]);
      const identity = new FakeIdentity([tokenResponse("access-1", 3599)]);
      const { auth, storage } = makeAuth({ stub, identity });

      const account = await auth.signIn();
      expect(account).toEqual({ email: "student@example.com" });
      expect(await auth.currentAccount).toEqual(account);

      expect(stub.requests).toHaveLength(1);
      const request = stub.requests[0]!;
      expect(request.url).toBe("https://openidconnect.googleapis.com/v1/userinfo");
      expect(request.method).toBe("GET");
      expect(request.headers).toEqual({ Authorization: "Bearer access-1" });

      expect(stored(storage)).toEqual({ accessToken: "access-1", expiresAt: new Date(1_800_003_599_000), account, sub: "1234",
        sessionID: expect.any(String), credentialVersion: expect.any(String) });
      expect(await auth.validAccessToken()).toBe("access-1");
      expect(identity.requests).toHaveLength(1);
      expect(stub.requests).toHaveLength(1);
    });

    test("expires_in given as text is read as seconds", async () => {
      const { auth, storage } = makeAuth({ stub: new Stub([userinfo("s@example.com")]), identity: new FakeIdentity([tokenResponse("access-1", "3599")]) });
      await auth.signIn();
      expect(stored(storage).expiresAt).toEqual(new Date(1_800_003_599_000));
    });

    test("a new GoogleAuth reads the kept token", async () => {
      const { storage } = await signedIn();
      const { auth, identity } = makeAuth({ storage });
      expect(await auth.currentAccount).toEqual({ email: "s@example.com" });
      expect(await auth.validAccessToken()).toBe("access-1");
      expect(identity.requests).toHaveLength(0);
    });

    // Replaces refreshesShortlyBeforeExpiry: renewal asks Google again, silently, for the same account.
    test("renews silently shortly before expiry", async () => {
      const { auth, identity, clock, storage, stub } = await signedIn();
      clock.advance(3600 - 121);
      expect(await auth.validAccessToken()).toBe("access-1");
      expect(identity.requests).toHaveLength(1);

      identity.enqueue([tokenResponse("access-2")]);
      stub.enqueue([userinfo("s@example.com")]);
      clock.advance(2);
      expect(await auth.validAccessToken()).toBe("access-2");
      const renewal = identity.requests.at(-1)!;
      expect(renewal.config.client_id).toBe(config.clientID);
      expect(renewal.config.scope).toBe("https://www.googleapis.com/auth/drive.appdata openid email");
      expect(renewal.override).toEqual({ prompt: "none", login_hint: "1234" });

      const tokens = stored(storage);
      expect(tokens.accessToken).toBe("access-2");
      expect(tokens.account).toEqual({ email: "s@example.com" });
      expect(tokens.expiresAt).toEqual(new Date(clock.now.getTime() + 3600_000));
    });

    test("concurrent callers share one renewal", async () => {
      const { auth, identity, stub } = await signedIn();
      auth.invalidateAccessToken();
      const first = auth.validAccessToken();
      const second = auth.validAccessToken();
      await settle();
      expect(identity.requests).toHaveLength(2);
      stub.enqueue([userinfo("s@example.com")]);
      identity.requests[1]!.respond(tokenResponse("access-2"));
      expect(await Promise.all([first, second])).toEqual(["access-2", "access-2"]);
    });

    test("rejects a renewed token for a different Google subject before any Drive request", async () => {
      const { auth, identity, storage, stub } = await signedIn();
      const { store } = await GoogleDriveRemoteStore.forCurrentAccount(auth, stub.fetch);
      auth.invalidateAccessToken();
      identity.enqueue([tokenResponse("access-2")]);
      stub.enqueue([StubResponse.json('{"sub":"9999","email":"s@example.com"}')]);
      await expectRemoteStoreError(store.list(), { kind: "unauthorized" });
      expect(stub.requests.map((request) => request.url)).toEqual([GoogleAuth.userinfoEndpoint, GoogleAuth.userinfoEndpoint]);
      expect(stored(storage).accessToken).toBe("access-1");
      expect(await auth.currentAccount).toEqual({ email: "s@example.com" });
    });

    test("requires reconnect for legacy credentials without a verified subject", async () => {
      const storage = new MemoryTokenStorage();
      storage.data = Tokens.encode({ accessToken: "access-1", expiresAt: new Date(1_800_003_600_000), account: { email: "s@example.com" } });
      const { auth, identity, stub } = makeAuth({ storage });
      await expectRemoteStoreError(auth.validAccessToken(), { kind: "unauthorized" });
      expect(identity.requests).toHaveLength(0);
      expect(stub.requests).toHaveLength(0);
      expect(await auth.currentAccount).toEqual({ email: "s@example.com" });
    });

    test("rejects sign-in without a Google subject", async () => {
      const { auth, storage } = makeAuth({
        stub: new Stub([StubResponse.json('{"email":"s@example.com"}')]),
        identity: new FakeIdentity([tokenResponse("access-1")]),
      });
      expectAuthError(await caught(auth.signIn()), { kind: "accountLookupFailed", status: 200, message: "Google's account details had no subject." });
      expect(storage.data).toBeUndefined();
    });

    test("userinfo failure never exposes the access credential in its error", async () => {
      const credential = "synthetic-" + "credential";
      const { auth } = makeAuth({
        stub: new Stub([StubResponse.json("echo " + credential, 401)]),
        identity: new FakeIdentity([tokenResponse(credential)]),
      });
      const error = await caught(auth.signIn());
      expect(error).toBeInstanceOf(GoogleAuthError);
      expect(JSON.stringify(error)).not.toContain(credential);
      expect(String(error)).not.toContain(credential);
    });

    test("userinfo transport failure never exposes the access credential in its error", async () => {
      const credential = "synthetic-" + "credential";
      const identity = new FakeIdentity([tokenResponse(credential)]);
      const auth = new GoogleAuth({
        config, tokenItem: new MemoryTokenStorage(), identity: identity.load,
        fetch: async () => { throw new TypeError("echo " + credential); },
      });
      const error = await caught(auth.signIn());
      expect(JSON.stringify(error)).not.toContain(credential);
      expect(String(error)).not.toContain(credential);
    });

    test("unknown GIS error codes cannot expose credentials", async () => {
      const credential = "synthetic-" + "credential";
      const { auth } = makeAuth({ identity: new FakeIdentity([{ error: credential }]) });
      expectAuthError(await caught(auth.signIn()), { kind: "denied", error: "unknown" });
    });

    test("rejects renewal without Drive permission before storing the token", async () => {
      const { auth, identity, storage, stub } = await signedIn();
      auth.invalidateAccessToken();
      identity.enqueue([tokenResponse("access-2", 3600, "openid email")]);
      await expectRemoteStoreError(auth.validAccessToken(), { kind: "unauthorized" });
      expect(stored(storage).accessToken).toBe("access-1");
      expect(stub.requests).toHaveLength(1);
    });

    test("sign-in cannot succeed after sign-out during credential persistence", async () => {
      const { auth, storage } = makeAuth({ stub: new Stub([userinfo("s@example.com")]), identity: new FakeIdentity([tokenResponse("access-1")]) });
      let release: () => void = () => {};
      const gate = new Promise<void>((resolve) => { release = resolve; });
      let writing = false;
      storage.write = async (value) => { writing = true; await gate; storage.data = value; };
      const signingIn = caught(auth.signIn());
      await settle();
      expect(writing).toBe(true);
      const signingOut = auth.signOut();
      release();
      expectAuthError(await signingIn, { kind: "cancelled" });
      await signingOut;
      expect(storage.data).toBeUndefined();
    });

    test("renewal cannot return a token after sign-out during credential persistence", async () => {
      const { auth, identity, storage, stub } = await signedIn();
      let release: () => void = () => {};
      const gate = new Promise<void>((resolve) => { release = resolve; });
      let writing = false;
      // Renewal saves through replace.
      storage.beforeReplace = async () => { writing = true; await gate; };
      auth.invalidateAccessToken();
      identity.enqueue([tokenResponse("access-2")]);
      stub.enqueue([userinfo("s@example.com")]);
      const renewing = expectRemoteStoreError(auth.validAccessToken(), { kind: "notSignedIn" });
      await settle();
      expect(writing).toBe(true);
      const signingOut = auth.signOut();
      release();
      await renewing;
      await signingOut;
      expect(storage.data).toBeUndefined();
    });

    test("cached token lookup cannot return a token after sign-out starts", async () => {
      const { auth } = await signedIn();
      const reading = expectRemoteStoreError(auth.validAccessToken(), { kind: "notSignedIn" });
      const signingOut = auth.signOut();
      await reading;
      await signingOut;
    });

    test("a pending GIS popup for the old account cannot block the new account renewal", async () => {
      const { auth, identity, stub } = await signedIn();
      auth.invalidateAccessToken();
      const old = caught(auth.validAccessToken());
      await settle();
      const oldRequest = identity.requests[1]!;
      await auth.signOut();
      identity.enqueue([tokenResponse("access-2")]);
      stub.enqueue([StubResponse.json('{"sub":"5678","email":"other@example.com"}')]);
      await auth.signIn();
      auth.invalidateAccessToken();
      const fresh = auth.validAccessToken();
      const freshOutcome = caught(fresh);
      await settle();
      const count = identity.requests.length;
      if (count === 4) {
        stub.enqueue([StubResponse.json('{"sub":"5678","email":"other@example.com"}')]);
        identity.requests[3]!.respond(tokenResponse("access-3"));
        expect(await fresh).toBe("access-3");
      }
      oldRequest.respond(tokenResponse("access-old"));
      await old;
      await freshOutcome;
      expect(count).toBe(4);
    });

    test("a renewal that finishes after sign-out is discarded", async () => {
      const { auth, identity, storage } = await signedIn();
      auth.invalidateAccessToken();
      const refreshing = caught(auth.validAccessToken());
      await settle();
      expect(identity.requests).toHaveLength(2);
      await auth.signOut();
      identity.requests[1]!.respond(tokenResponse("access-2"));
      expect(await refreshing).toBeInstanceOf(Error);
      expect(storage.data).toBeUndefined();
      expect(await auth.currentAccount).toBeUndefined();
    });

    test("an invalidated token renews on next use", async () => {
      const { auth, identity, stub } = await signedIn();
      auth.invalidateAccessToken();
      identity.enqueue([tokenResponse("access-2")]);
      stub.enqueue([userinfo("s@example.com")]);
      expect(await auth.validAccessToken()).toBe("access-2");
      expect(identity.requests).toHaveLength(2);
    });

    // Replaces failedRefreshIsUnauthorized: a renewal that needs the user is unauthorized, and the account is kept so
    // the app can offer Reconnect.
    test("a renewal that needs the user is unauthorized and keeps the account", async () => {
      const { auth, identity, clock, stub } = await signedIn();
      clock.advance(3600);
      const needsUser: IdentityAnswer[] = [
        { error: "interaction_required", error_description: "User interaction required." },
        { error: "access_denied" },
        { nonOAuthError: "popup_failed_to_open" },
        { nonOAuthError: "popup_closed" },
        { token_type: "Bearer" },
      ];
      for (const answer of needsUser) {
        identity.enqueue([answer]);
        await expectRemoteStoreError(auth.validAccessToken(), { kind: "unauthorized" });
      }

      identity.offline = true;
      await expectRemoteStoreError(auth.validAccessToken());
      expect(await auth.currentAccount).toEqual({ email: "s@example.com" });

      identity.offline = false;
      identity.enqueue([tokenResponse("access-2")]);
      stub.enqueue([userinfo("s@example.com")]);
      expect(await auth.validAccessToken()).toBe("access-2");
    });

    test("not signed in", async () => {
      const { auth, identity } = makeAuth({ identity: new FakeIdentity([{ nonOAuthError: "popup_closed" }]) });
      await expectRemoteStoreError(auth.validAccessToken(), { kind: "notSignedIn" });
      expect(await auth.currentAccount).toBeUndefined();
      expectAuthError(await caught(auth.signIn()), { kind: "cancelled" });
      expect(identity.requests).toHaveLength(1);
    });

    // Replaces rejectsBadCallbacks: what Google Identity Services can answer instead of a usable token.
    test("sign-in failures", async () => {
      const cases: [IdentityAnswer, StubResponse[], GoogleAuthError["reason"]][] = [
        [{ error: "access_denied" }, [], { kind: "denied", error: "access_denied" }],
        [{ nonOAuthError: "popup_failed_to_open" }, [], { kind: "popupBlocked" }],
        [{ nonOAuthError: "unknown" }, [], { kind: "cancelled" }],
        // The user unticked the Drive permission on the consent screen.
        [tokenResponse("access-1", 3600, "openid https://www.googleapis.com/auth/userinfo.email"), [], { kind: "denied", error: "access_denied" }],
        [{ token_type: "Bearer" }, [], { kind: "accountLookupFailed", status: 200, message: "Google's token response had no access token." }],
        [tokenResponse("access-1"), [StubResponse.json(`{"error":"invalid_token"}`, 401)], { kind: "accountLookupFailed", status: 401, message: "Google rejected the account lookup." }],
        [tokenResponse("access-1"), [StubResponse.json(`{"sub":"1234"}`)], { kind: "accountLookupFailed", status: 200, message: "Google's account details had no email." }],
      ];
      for (const [answer, responses, reason] of cases) {
        const { auth, storage } = makeAuth({ stub: new Stub(responses), identity: new FakeIdentity([answer]) });
        expectAuthError(await caught(auth.signIn()), reason);
        expect(storage.data).toBeUndefined();
        expect(await auth.currentAccount).toBeUndefined();
      }

      const { auth } = makeAuth({ stub: new Stub([{ failure: true }]), identity: new FakeIdentity([tokenResponse("access-1")]) });
      await expectRemoteStoreError(auth.signIn());
    });

    test("failed local deletion rejects sign-out and blocks stale credentials", async () => {
      const { auth, storage, identity } = await signedIn();
      storage.delete = async () => { throw new Error("deletion failed"); };
      identity.offline = true;
      const error = await caught(auth.signOut());
      expect(await auth.currentAccount).toBeUndefined();
      await expectRemoteStoreError(auth.validAccessToken(), { kind: "notSignedIn" });
      expect(error).toEqual(new Error("deletion failed"));
    });

    test("another tab cannot use cached credentials after sign-out", async () => {
      const { auth, storage } = await signedIn();
      const { auth: other } = makeAuth({ storage });
      expect(await other.validAccessToken()).toBe("access-1");
      await auth.signOut();
      expect(await other.currentAccount).toBeUndefined();
      await expectRemoteStoreError(other.validAccessToken(), { kind: "notSignedIn" });
    });

    test("another tab renewing the same account's token keeps this tab's sign-in", async () => {
      const { auth, storage, identity, stub } = await signedIn();
      const { auth: other } = makeAuth({ storage });
      const sent: (string | null)[] = [];
      const { store } = await GoogleDriveRemoteStore.forCurrentAccount(other, async (_url, init) => {
        sent.push(new Headers(init?.headers).get("Authorization"));
        return new Response('{"files":[]}');
      });
      auth.invalidateAccessToken();
      const renewing = auth.validAccessToken();
      await settle();
      stub.enqueue([userinfo("s@example.com")]);
      identity.requests.at(-1)!.respond(tokenResponse("access-2"));
      expect(await renewing).toBe("access-2");
      expect(await store.list()).toEqual([]);
      expect(sent.at(-1)).toBe("Bearer access-2");
    });

    test("a renewal whose write lands after another tab signed out does not restore the credentials", async () => {
      const { auth, storage } = await signedIn();
      const { auth: other, identity, stub } = makeAuth({ storage });
      expect(await other.validAccessToken()).toBe("access-1");
      other.invalidateAccessToken();
      let release!: () => void;
      const released = new Promise<void>((resolve) => { release = resolve; });
      let reached!: () => void;
      const atWrite = new Promise<void>((resolve) => { reached = resolve; });
      storage.beforeReplace = async () => { reached(); await released; };
      const pending = caught(other.validAccessToken());
      await settle();
      stub.enqueue([userinfo("s@example.com")]);
      identity.requests.at(-1)!.respond(tokenResponse("access-2"));
      await atWrite;
      storage.beforeReplace = undefined;
      await auth.signOut();
      release();
      expect(await pending).toMatchObject({ reason: { kind: "notSignedIn" } });
      expect(storage.data).toBeUndefined();
      await expectRemoteStoreError(other.validAccessToken(), { kind: "notSignedIn" });
    });

    test("a Drive store whose renewal lost to another tab's account switch stops for good", async () => {
      const { auth, storage, identity, stub } = await signedIn();
      const sent: (string | null)[] = [];
      const { store } = await GoogleDriveRemoteStore.forCurrentAccount(auth, async (_url, init) => {
        sent.push(new Headers(init?.headers).get("Authorization"));
        return new Response('{"files":[]}');
      });
      auth.invalidateAccessToken();
      // Another tab signs into account B just before this tab's renewal saves.
      storage.beforeReplace = async () => {
        storage.beforeReplace = undefined;
        storage.data = Tokens.encode({ accessToken: "access-b", expiresAt: new Date(Date.now() + 3_600_000), account: { email: "b@example.com" }, sub: "sub-b" });
      };
      const listing = caught(store.list());
      await settle();
      stub.enqueue([userinfo("s@example.com")]);
      identity.requests.at(-1)!.respond(tokenResponse("access-2"));
      expect(await listing).toMatchObject({ reason: { kind: "notSignedIn" } });
      await expectRemoteStoreError(store.list(), { kind: "notSignedIn" });
      expect(sent).toEqual([]);
    });

    test("another tab's pending renewal cannot restore deleted credentials", async () => {
      const { auth, storage } = await signedIn();
      const { auth: other, identity, stub } = makeAuth({ storage });
      expect(await other.validAccessToken()).toBe("access-1");
      other.invalidateAccessToken();
      const pending = caught(other.validAccessToken());
      await settle();
      expect(identity.requests).toHaveLength(1);
      await auth.signOut();
      stub.enqueue([userinfo("s@example.com")]);
      identity.requests[0]!.respond(tokenResponse("access-2"));
      expect(await pending).toMatchObject({ reason: { kind: "notSignedIn" } });
      expect(storage.data).toBeUndefined();
    });
    test("a pending renewal cannot overwrite a later sign-in to the same account", async () => {
      const { auth, storage, identity, stub } = await signedIn();
      const other = makeAuth({ storage, stub: new Stub([userinfo("s@example.com")]),
        identity: new FakeIdentity([tokenResponse("new-login")]) });
      const { generation } = await auth.currentSignIn();
      auth.invalidateAccessToken();
      const pending = caught(auth.validAccessToken());
      await settle();
      await other.auth.signOut();
      await other.auth.signIn();
      stub.enqueue([userinfo("s@example.com")]);
      identity.requests.at(-1)!.respond(tokenResponse("old-renewal"));
      expect(await pending).toMatchObject({ reason: { kind: "notSignedIn" } });
      expect(stored(storage).accessToken).toBe("new-login");
      await expectRemoteStoreError(auth.checkGeneration(generation), { kind: "notSignedIn" });
    });
    test("concurrent renewals cannot replace a newer grant for the same sign-in", async () => {
      const { auth, storage, identity, stub } = await signedIn();
      const other = makeAuth({ storage, stub: new Stub([userinfo("s@example.com")]),
        identity: new FakeIdentity([tokenResponse("new-renewal")]) });
      const { generation } = await auth.currentSignIn();
      auth.invalidateAccessToken();
      const pending = auth.validAccessToken();
      await settle();
      await other.auth.currentAccount;
      other.auth.invalidateAccessToken();
      expect(await other.auth.validAccessToken()).toBe("new-renewal");
      stub.enqueue([userinfo("s@example.com")]);
      identity.requests.at(-1)!.respond(tokenResponse("old-renewal"));
      expect(await pending).toBe("new-renewal");
      expect(stored(storage).accessToken).toBe("new-renewal");
      await auth.checkGeneration(generation);
    });

    test("a cancelled Drive request stays a cancellation; only network failures map to network", async () => {
      const { auth } = await signedIn();
      const abort = new DOMException("The operation was aborted.", "AbortError");
      const { store } = await GoogleDriveRemoteStore.forCurrentAccount(auth, async () => { throw abort; });
      expect(await caught(store.list())).toBe(abort);
    });

    test("a Drive response after sign-out is rejected", async () => {
      const { auth } = await signedIn();
      const { store } = await GoogleDriveRemoteStore.forCurrentAccount(auth, async () => {
        await auth.signOut();
        return new Response('{"files":[]}');
      });
      await expectRemoteStoreError(store.list(), { kind: "notSignedIn" });
    });

    test("sign-out revokes then forgets", async () => {
      const { auth, identity, storage } = await signedIn();
      await auth.signOut();
      expect(identity.revoked).toEqual(["access-1"]);
      expect(storage.data).toBeUndefined();
      expect(await auth.currentAccount).toBeUndefined();
      await expectRemoteStoreError(auth.validAccessToken(), { kind: "notSignedIn" });
    });

    test("sign-out revokes a token it only finds in storage", async () => {
      const { storage } = await signedIn();
      const { auth, identity } = makeAuth({ storage });
      await auth.signOut();
      expect(identity.revoked).toEqual(["access-1"]);
      expect(storage.data).toBeUndefined();
    });

    test("sign-out works offline", async () => {
      const { auth, identity, storage } = await signedIn();
      identity.offline = true;
      await auth.signOut();
      expect(storage.data).toBeUndefined();
      expect(identity.revoked).toEqual([]);
    });

    /** Before, sign-out forgot the tokens only after Google answered the revocation, erasing this new sign-in. */
    test("a sign-in that finishes while sign-out revokes is kept", async () => {
      const { auth, identity, stub, storage } = await signedIn();
      identity.holdRevocations = true;
      const signingOut = auth.signOut();
      await settle();
      expect(identity.heldRevocations).toHaveLength(1);
      identity.enqueue([tokenResponse("access-2")]);
      stub.enqueue([userinfo("other@example.com")]);
      const account = await auth.signIn();
      identity.heldRevocations[0]!();
      await signingOut;

      expect(account).toEqual({ email: "other@example.com" });
      expect(await auth.currentAccount).toEqual(account);
      expect(stored(storage).accessToken).toBe("access-2");
    });

    test("a sign-in that started before a sign-out is discarded", async () => {
      const { auth, identity, storage } = makeAuth({ stub: new Stub([userinfo("s@example.com")]) });
      const signingIn = caught(auth.signIn());
      await settle();
      expect(identity.requests).toHaveLength(1);
      await auth.signOut();
      identity.requests[0]!.respond(tokenResponse("access-1"));

      expectAuthError(await signingIn, { kind: "cancelled" });
      expect(storage.data).toBeUndefined();
      expect(await auth.currentAccount).toBeUndefined();
    });

    test("a sign-in overtaken by another sign-in is discarded", async () => {
      const { auth, identity, stub, storage } = makeAuth({ stub: new Stub([userinfo("second@example.com"), userinfo("first@example.com")]) });
      const first = caught(auth.signIn());
      await settle();
      identity.enqueue([tokenResponse("access-2")]);
      expect(await auth.signIn()).toEqual({ email: "second@example.com" });
      identity.requests[0]!.respond(tokenResponse("access-1"));

      expectAuthError(await first, { kind: "cancelled" });
      expect(await auth.currentAccount).toEqual({ email: "second@example.com" });
      expect(stored(storage).accessToken).toBe("access-2");
    });

    test("a token read that finishes after sign-out is discarded", async () => {
      const { storage } = await signedIn();
      const { auth } = makeAuth({ storage });
      const reading = auth.validAccessToken();
      const signingOut = auth.signOut();
      await expectRemoteStoreError(reading, { kind: "notSignedIn" });
      await signingOut;
      expect(await auth.currentAccount).toBeUndefined();
      expect(storage.data).toBeUndefined();
    });

    /** A sync started for one account must not finish against the next one's Drive. */
    test("a Drive store stops once the account changes", async () => {
      const { auth, stub, identity } = await signedIn();
      const { store, account } = await GoogleDriveRemoteStore.forCurrentAccount(auth, stub.fetch);
      expect(account).toEqual({ email: "s@example.com" });
      stub.enqueue([StubResponse.json(`{"files":[]}`)]);
      expect(await store.list()).toEqual([]);
      expect(stub.requests.at(-1)!.headers.Authorization).toBe("Bearer access-1");

      identity.enqueue([tokenResponse("access-2")]);
      stub.enqueue([userinfo("other@example.com")]);
      await auth.signOut();
      await auth.signIn();
      const sent = stub.requests.length;
      await expectRemoteStoreError(store.list(), { kind: "notSignedIn" });
      expect(stub.requests).toHaveLength(sent);

      const fresh = await GoogleDriveRemoteStore.forCurrentAccount(auth, stub.fetch);
      expect(fresh.account).toEqual({ email: "other@example.com" });
      stub.enqueue([StubResponse.json(`{"files":[]}`)]);
      expect(await fresh.store.list()).toEqual([]);
      expect(stub.requests.at(-1)!.headers.Authorization).toBe("Bearer access-2");
    });

    test("a Drive store stops once another account signs in, even without a sign-out", async () => {
      const { auth, stub, identity } = await signedIn();
      const { store } = await GoogleDriveRemoteStore.forCurrentAccount(auth, stub.fetch);
      identity.enqueue([tokenResponse("access-2")]);
      stub.enqueue([userinfo("other@example.com")]);
      await auth.signIn();
      const sent = stub.requests.length;
      await expectRemoteStoreError(store.list(), { kind: "notSignedIn" });
      expect(stub.requests).toHaveLength(sent);
    });

    test("a Drive store for an account renews through GoogleAuth after a 401", async () => {
      const { auth, stub, identity } = await signedIn();
      const { store } = await GoogleDriveRemoteStore.forCurrentAccount(auth, stub.fetch);
      identity.enqueue([tokenResponse("access-2")]);
      stub.enqueue([StubResponse.driveError(401, "authError"), userinfo("s@example.com"), StubResponse.json(`{"files":[]}`)]);
      expect(await store.list()).toEqual([]);
      expect(stub.requests.filter((r) => r.url.startsWith(GoogleDriveRemoteStore.apiBase)).map((r) => r.headers.Authorization)).toEqual(["Bearer access-1", "Bearer access-2"]);
      expect(identity.requests.at(-1)!.override).toEqual({ prompt: "none", login_hint: "1234" });
    });

    test("a Drive store needs a signed-in account", async () => {
      const { auth } = makeAuth();
      await expectRemoteStoreError(GoogleDriveRemoteStore.forCurrentAccount(auth), { kind: "notSignedIn" });
    });
  });

  // Drive

  describe("Drive", () => {
    function store(stub: Stub, sleeps: number[] = []): GoogleDriveRemoteStore {
      return new GoogleDriveRemoteStore({
        accessToken: async () => "token-1",
        invalidateToken: () => {},
        fetch: stub.fetch,
        sleep: async (seconds) => {
          sleeps.push(seconds);
        },
      });
    }

    const file = (id: string, name: string): RemoteFile => ({ id, name, modifiedAt: new Date(), properties: {} });

    test("list follows pages", async () => {
      const stub = new Stub([
        StubResponse.json(`{"nextPageToken":"page-2","files":[${driveFileJSON("f1", "script-a.json")}]}`),
        StubResponse.json(`{"files":[${driveFileJSON("f2", "take-b.json", `{"kind":"take","deleted":"1"}`)}]}`),
      ]);
      const files = await store(stub).list();
      expect(files.map((f) => f.id)).toEqual(["f1", "f2"]);
      expect(files[0]!.name).toBe("script-a.json");
      expect(files[0]!.size).toBe(42);
      expect(files[0]!.properties).toEqual({ kind: "script" });
      expect(Math.abs(files[0]!.modifiedAt.getTime() / 1000 - 1_796_896_800.123)).toBeLessThan(0.0005);
      expect(files[1]!.properties).toEqual({ kind: "take", deleted: "1" });

      const first = stub.requests[0]!;
      const url = new URL(first.url);
      expect(url.pathname).toBe("/drive/v3/files");
      expect(url.host).toBe("www.googleapis.com");
      expect(first.method).toBe("GET");
      expect(first.headers.Authorization).toBe("Bearer token-1");
      expect(queryItems(first.url)).toEqual({
        spaces: "appDataFolder",
        pageSize: "1000",
        fields: "nextPageToken,files(id,name,modifiedTime,size,appProperties)",
      });
      expect(first.url).toBe(
        "https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&pageSize=1000&fields=nextPageToken%2Cfiles%28id%2Cname%2CmodifiedTime%2Csize%2CappProperties%29",
      );
      expect(queryItems(stub.requests[1]!.url).pageToken).toBe("page-2");
    });

    test("list preserves an own __proto__ application property", async () => {
      const stub = new Stub([StubResponse.json(`{"files":[${driveFileJSON("f1", "x", '{"__proto__":"value","kind":"script"}')}]}`)]);
      const files = await store(stub).list();
      expect(Object.hasOwn(files[0]!.properties, "__proto__")).toBe(true);
      expect(files[0]!.properties["__proto__"]).toBe("value");
    });

    test("list does not expose rounded or out-of-range file sizes", async () => {
      const sizes = ["9007199254740991", "9007199254740993", "9223372036854775807", "9223372036854775808"];
      const filesJSON = sizes.map((size, index) => driveFileJSON(String(index), "x").replace('"size":"42"', `"size":"${size}"`));
      const stub = new Stub([StubResponse.json(`{"files":[${filesJSON.join(",")}]}`)]);
      expect((await store(stub).list()).map((file) => file.size)).toEqual([Number.MAX_SAFE_INTEGER, undefined, undefined, undefined]);
    });

    test("first changes takes a start token then lists", async () => {
      const stub = new Stub([
        StubResponse.json(`{"kind":"drive#startPageToken","startPageToken":"100"}`),
        StubResponse.json(`{"files":[${driveFileJSON("f1", "script-a.json")}]}`),
      ]);
      const changes = await store(stub).changes(undefined);
      expect(changes.nextToken).toBe("100");
      expect(changes.changed.map((f) => f.id)).toEqual(["f1"]);
      expect(changes.removedIDs).toEqual([]);
      expect(stub.requests.map((r) => new URL(r.url).pathname)).toEqual(["/drive/v3/changes/startPageToken", "/drive/v3/files"]);
    });

    test("changes follow pages and report removals", async () => {
      const stub = new Stub([
        StubResponse.json(`{"nextPageToken":"7","changes":[
          {"fileId":"a","removed":false,"file":${driveFileJSON("a", "script-a.json")}},
          {"fileId":"b","removed":true},
          {"fileId":"c","removed":false,"file":${driveFileJSON("c", "script-c.json")}}]}`),
        StubResponse.json(`{"newStartPageToken":"99","changes":[
          {"fileId":"d","removed":false,"file":${driveFileJSON("d", "script-d.json", undefined, true)}},
          {"fileId":"a","removed":false,"file":${driveFileJSON("a", "script-a2.json")}},
          {"fileId":"c","removed":true}]}`),
      ]);
      const changes = await store(stub).changes("5");
      expect(changes.changed.map((f) => f.name)).toEqual(["script-a2.json"]);
      expect(changes.removedIDs).toEqual(["b", "c", "d"]);
      expect(changes.nextToken).toBe("99");

      const first = stub.requests[0]!;
      expect(new URL(first.url).pathname).toBe("/drive/v3/changes");
      expect(queryItems(first.url)).toEqual({
        pageToken: "5",
        spaces: "appDataFolder",
        includeRemoved: "true",
        pageSize: "1000",
        fields: "nextPageToken,newStartPageToken,changes(fileId,removed,file(id,name,modifiedTime,size,appProperties,trashed))",
      });
      expect(queryItems(stub.requests[1]!.url).pageToken).toBe("7");
    });

    test("metadata", async () => {
      const stub = new Stub([
        StubResponse.json(driveFileJSON("f1", "script-a.json", undefined, false)),
        StubResponse.driveError(404, "notFound"),
        StubResponse.json(driveFileJSON("f3", "script-c.json", undefined, true)),
      ]);
      const drive = store(stub);
      expect((await drive.metadata("f1"))?.name).toBe("script-a.json");
      expect(await drive.metadata("f2")).toBeUndefined();
      expect(await drive.metadata("f3")).toBeUndefined();
      expect(new URL(stub.requests[0]!.url).pathname).toBe("/drive/v3/files/f1");
      expect(queryItems(stub.requests[0]!.url)).toEqual({ fields: "id,name,modifiedTime,size,appProperties,trashed" });
    });

    test("download reads media", async () => {
      const stub = new Stub([{ body: new Uint8Array([0, 1, 2, 255]) }]);
      const data = await store(stub).download(file("f1", "audio-x.m4a"));
      expect(data).toEqual(new Uint8Array([0, 1, 2, 255]));
      expect(new URL(stub.requests[0]!.url).pathname).toBe("/drive/v3/files/f1");
      expect(queryItems(stub.requests[0]!.url)).toEqual({ alt: "media" });
    });

    test("create uses a multipart body in the app-data folder", async () => {
      const stub = new Stub([StubResponse.json(driveFileJSON("new", "script-a.json"))]);
      const created = await store(stub).upload(
        "script-a.json",
        new TextEncoder().encode(`{"kind":"script"}`),
        "application/json",
        { kind: "script", deleted: "0" },
        undefined,
      );
      expect(created.id).toBe("new");

      const request = stub.requests[0]!;
      expect(request.method).toBe("POST");
      expect(request.url).toBe("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id%2Cname%2CmodifiedTime%2Csize%2CappProperties");
      const contentType = request.headers["Content-Type"]!;
      expect(contentType.startsWith("multipart/related; boundary=")).toBe(true);
      const boundary = contentType.slice("multipart/related; boundary=".length);
      expect(boundary).toMatch(/^dontgetnervous-[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/);
      expect(bodyText(request)).toBe(
        `--${boundary}\r\n` +
          `Content-Type: application/json; charset=UTF-8\r\n` +
          `\r\n` +
          `{"appProperties":{"deleted":"0","kind":"script"},"name":"script-a.json","parents":["appDataFolder"]}\r\n` +
          `--${boundary}\r\n` +
          `Content-Type: application/json\r\n` +
          `\r\n` +
          `{"kind":"script"}\r\n` +
          `--${boundary}--`,
      );
      // fetch forbids setting Content-Length and sends the right value itself.
      expect(request.headers["Content-Length"]).toBeUndefined();
    });

    test("replace updates the existing file", async () => {
      const stub = new Stub([StubResponse.json(driveFileJSON("f1", "audio-t.m4a"))]);
      await store(stub).upload("audio-t.m4a", new Uint8Array([9, 8, 7]), "audio/mp4", { kind: "audio" }, file("f1", "audio-t.m4a"));
      const request = stub.requests[0]!;
      expect(request.method).toBe("PATCH");
      expect(new URL(request.url).pathname).toBe("/upload/drive/v3/files/f1");
      expect(queryItems(request.url).uploadType).toBe("multipart");
      const boundary = request.headers["Content-Type"]!.slice("multipart/related; boundary=".length);
      const encoder = new TextEncoder();
      const expected = [
        ...encoder.encode(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`),
        ...encoder.encode(`{"appProperties":{"kind":"audio"},"name":"audio-t.m4a"}`),
        ...encoder.encode(`\r\n--${boundary}\r\nContent-Type: audio/mp4\r\n\r\n`),
        9,
        8,
        7,
        ...encoder.encode(`\r\n--${boundary}--`),
      ];
      expect(request.body).toEqual(new Uint8Array(expected));
    });

    test("upload metadata keeps slashes unescaped", async () => {
      const stub = new Stub([StubResponse.json(driveFileJSON("f1", "x"))]);
      await store(stub).upload("a/b.json", new Uint8Array(), "application/json", { path: "x/y" }, file("f1", "x"));
      expect(bodyText(stub.requests[0]!)).toContain(`{"appProperties":{"path":"x/y"},"name":"a/b.json"}`);
    });

    test("delete removes the file", async () => {
      const stub = new Stub([{ status: 204 }]);
      await store(stub).delete(file("f1", "x"));
      expect(stub.requests[0]!.method).toBe("DELETE");
      expect(stub.requests[0]!.url).toBe("https://www.googleapis.com/drive/v3/files/f1");
    });

    test("unauthorized renews once then gives up", async () => {
      let count = 0;
      let invalidations = 0;
      const stub = new Stub([StubResponse.driveError(401, "authError"), StubResponse.json(`{"files":[]}`)]);
      const drive = new GoogleDriveRemoteStore({
        accessToken: async () => `token-${++count}`,
        invalidateToken: () => {
          invalidations += 1;
        },
        fetch: stub.fetch,
        sleep: async () => {},
      });
      expect(await drive.list()).toEqual([]);
      expect(invalidations).toBe(1);
      expect(stub.requests.map((r) => r.headers.Authorization)).toEqual(["Bearer token-1", "Bearer token-2"]);

      stub.enqueue([StubResponse.driveError(401, "authError"), StubResponse.driveError(401, "authError")]);
      await expectRemoteStoreError(drive.list(), { kind: "unauthorized" });
      expect(invalidations).toBe(2);
    });

    test("Drive errors never expose the access credential", async () => {
      const credential = "token-" + "1";
      const stub = new Stub([StubResponse.driveError(500, "backendError", "echo " + credential)]);
      const error = await caught(store(stub).list());
      expect(error).toBeInstanceOf(Error);
      expect(String(error)).not.toContain(credential);
      expect(JSON.stringify(error)).not.toContain(credential);
    });

    test("Drive transport errors never expose the access credential", async () => {
      const credential = "synthetic-" + "credential";
      const drive = new GoogleDriveRemoteStore({
        accessToken: async () => credential,
        fetch: async () => { throw new TypeError("echo " + credential); },
      });
      const error = await caught(drive.list());
      expect(error).toMatchObject({ reason: { kind: "network" } });
      expect(String(error)).not.toContain(credential);
      expect(JSON.stringify(error)).not.toContain(credential);
    });

    test("error mapping", async () => {
      const stub = new Stub();
      const drive = store(stub);
      const remote = file("f1", "x");

      stub.enqueue([StubResponse.driveError(403, "storageQuotaExceeded", "The user's Drive storage quota has been exceeded.")]);
      await expectRemoteStoreError(drive.upload("x", new Uint8Array(), "application/json", {}, undefined), { kind: "quotaExceeded" });
      stub.enqueue([StubResponse.driveError(404, "notFound")]);
      await expectRemoteStoreError(drive.download(remote), { kind: "notFound" });
      stub.enqueue([StubResponse.driveError(404, "notFound")]);
      await expectRemoteStoreError(drive.delete(remote), { kind: "notFound" });
      stub.enqueue([StubResponse.driveError(500, "backendError", "Backend Error")]);
      await expectRemoteStoreError(drive.list(), { kind: "server", status: 500, message: "Backend Error" });
      stub.enqueue([StubResponse.driveError(403, "insufficientFilePermissions", "No access")]);
      await expectRemoteStoreError(drive.list(), { kind: "server", status: 403, message: "No access" });
      stub.enqueue([StubResponse.json("<html>Bad Gateway</html>", 502)]);
      await expectRemoteStoreError(drive.list(), { kind: "server", status: 502, message: "bad gateway" });
      stub.enqueue([{ failure: true }]);
      await expectRemoteStoreError(drive.list());
      expect(stub.remaining).toBe(0);
    });

    test("rate limits back off and retry", async () => {
      const sleeps: number[] = [];
      const stub = new Stub([
        StubResponse.driveError(429, "rateLimitExceeded"),
        StubResponse.driveError(403, "rateLimitExceeded"),
        StubResponse.driveError(403, "userRateLimitExceeded"),
        StubResponse.json(`{"files":[]}`),
      ]);
      const drive = store(stub, sleeps);
      expect(await drive.list()).toEqual([]);
      expect(stub.requests).toHaveLength(4);
      expect(sleeps.map(Math.trunc)).toEqual([1, 2, 4]);

      stub.enqueue(Array.from({ length: 4 }, () => StubResponse.driveError(429, "rateLimitExceeded", "Slow down")));
      await expectRemoteStoreError(drive.list(), { kind: "server", status: 429, message: "Slow down" });
      expect(stub.requests).toHaveLength(8);
      expect(sleeps).toHaveLength(6);
    });
  });
});
