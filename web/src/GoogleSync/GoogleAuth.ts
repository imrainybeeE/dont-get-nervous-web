// Google sign-in with Google Identity Services' token model: a popup hands back a short-lived access token, and
// renewing it asks Google again without a prompt. A browser app with a web client gets no refresh token without a
// server. `loadGoogleIdentityServices` loads Google's script on first use.
import { RemoteStoreError } from "../Storage/index.ts";
import {
  asObject,
  asString,
  decodeDate,
  decodeJSONBytes,
  encodeDate,
  encodeJSONBytes,
  requiredField,
  type JSONObject,
  type JSONValue,
} from "../Support/JSONCoding.ts";
import { GoogleAuthConfig } from "./GoogleAuthConfig.ts";
import { newUUID } from "../Support/UUID.ts";
import type { Fetch } from "./GoogleDriveRemoteStore.ts";
import { abortable, GoogleTimeoutError, interactiveTimeout, requestBytes, responseTimeout, withDeadline } from "./GoogleTransport.ts";

export interface GoogleAccount {
  email: string;
}

export const GoogleAccount = {
  encode(account: GoogleAccount): JSONObject {
    return { email: account.email };
  },
  decode(value: JSONValue, path = ""): GoogleAccount {
    return { email: requiredField(asObject(value, path), "email", asString, path) };
  },
};

export type GoogleAuthErrorReason =
  | { kind: "cancelled" }
  /** Google returned an error instead of a token, such as "access_denied" when the user said no. Also "access_denied"
   *  when the user unticked the Drive permission on Google's consent screen. */
  | { kind: "denied"; error: string }
  /** The browser blocked Google's popup, usually because sign-in didn't start from a tap or click. */
  | { kind: "popupBlocked" }
  /** Google gave an access token but the account's email couldn't be read with it. */
  | { kind: "accountLookupFailed"; status: number; message: string };

export class GoogleAuthError extends Error {
  readonly reason: GoogleAuthErrorReason;
  constructor(reason: GoogleAuthErrorReason) {
    super(`GoogleAuthError.${reason.kind}${"error" in reason ? `: ${reason.error}` : "message" in reason ? `: ${reason.message}` : ""}`);
    this.name = "GoogleAuthError";
    this.reason = reason;
  }
}

/** Where tokens are kept. The app passes an item in the device-only IndexedDB secrets store, never synced data; tests
 *  use memory. */
export interface TokenStorage {
  read(): Promise<Uint8Array | undefined>;
  write(data: Uint8Array): Promise<void>;
  delete(): Promise<void>;
  /** Writes `data` only if `isCurrent` accepts what is stored, checked and written atomically (one IndexedDB
   *  transaction), so another tab's sign-out or account switch can't be undone. Returns whether it wrote. */
  replace(data: Uint8Array, isCurrent: (stored: Uint8Array | undefined) => boolean): Promise<boolean>;
}

// Google Identity Services

/** The part of Google Identity Services' `google.accounts.oauth2` this module uses, typed from Google's reference
 *  (developers.google.com/identity/oauth2/web/reference/js-reference). */
export interface GoogleOAuth2 {
  initTokenClient(config: TokenClientConfig): TokenClient;
  hasGrantedAllScopes(tokenResponse: TokenResponse, firstScope: string, ...restScopes: string[]): boolean;
  revoke(accessToken: string, done?: (response: RevocationResponse) => void): void;
}

export interface TokenClientConfig {
  client_id: string;
  scope: string;
  callback: (response: TokenResponse) => void;
  /** Errors outside OAuth: `type` is "popup_failed_to_open", "popup_closed" or "unknown". */
  error_callback?: (error: { type: string }) => void;
}

export interface OverridableTokenClientConfig {
  /** "" asks only the first time, "none" never shows a screen, "select_account" shows the account chooser. */
  prompt?: string;
  login_hint?: string;
}

export interface TokenClient {
  requestAccessToken(overrideConfig?: OverridableTokenClientConfig): void;
}

export interface TokenResponse {
  access_token?: string;
  /** Seconds. */
  expires_in?: number | string;
  scope?: string;
  token_type?: string;
  error?: string;
  error_description?: string;
}

export interface RevocationResponse {
  successful: boolean;
  error?: string;
  error_description?: string;
}

const identityScript = "https://accounts.google.com/gsi/client";
let loadingIdentity: Promise<GoogleOAuth2> | undefined;

function loadedOAuth2(): GoogleOAuth2 | undefined {
  return (globalThis as { google?: { accounts?: { oauth2?: GoogleOAuth2 } } }).google?.accounts?.oauth2;
}

/** Loads Google Identity Services into the page once, the first time it's needed. Offline, it fails at once with
 *  `RemoteStoreError.network` rather than opening a popup that can't reach Google. */
export function loadGoogleIdentityServices(): Promise<GoogleOAuth2> {
  if (globalThis.navigator?.onLine === false) {
    return Promise.reject(new RemoteStoreError({ kind: "network", message: "The device is offline." }));
  }
  const loaded = loadedOAuth2();
  if (loaded) return Promise.resolve(loaded);
  loadingIdentity ??= new Promise<GoogleOAuth2>((resolve, reject) => {
    const script = document.createElement("script");
    const cleanup = (): void => {
      clearTimeout(timer);
      script.onload = null;
      script.onerror = null;
    };
    const fail = (error: RemoteStoreError): void => {
      cleanup();
      script.remove();
      loadingIdentity = undefined;
      reject(error);
    };
    const timer = setTimeout(() => fail(new GoogleTimeoutError()), responseTimeout);
    script.src = identityScript;
    script.async = true;
    script.onload = () => {
      const oauth2 = loadedOAuth2();
      if (oauth2) { cleanup(); resolve(oauth2); }
      else fail(new RemoteStoreError({ kind: "network", message: "Google sign-in loaded without google.accounts.oauth2." }));
    };
    script.onerror = () => fail(new RemoteStoreError({ kind: "network", message: "Couldn't load Google sign-in." }));
    document.head.append(script);
  });
  return loadingIdentity;
}

type TokenOutcome = { kind: "response"; response: TokenResponse } | { kind: "nonOAuthError"; type: string };

// GoogleAuth

/** What's kept on the device. There is no refresh token: the token model doesn't give one. */
export interface Tokens {
  accessToken: string;
  expiresAt: Date;
  account: GoogleAccount;
  /** Verified OpenID Connect subject; absent only in legacy device credentials. */
  sub?: string | undefined;
  sessionID?: string | undefined;
  credentialVersion?: string | undefined;
}

export const Tokens = {
  encode(tokens: Tokens): Uint8Array {
    return encodeJSONBytes({
      accessToken: tokens.accessToken,
      expiresAt: encodeDate(tokens.expiresAt),
      account: GoogleAccount.encode(tokens.account),
      ...(tokens.sub === undefined ? {} : { sub: tokens.sub }),
      ...(tokens.sessionID === undefined ? {} : { sessionID: tokens.sessionID }),
      ...(tokens.credentialVersion === undefined ? {} : { credentialVersion: tokens.credentialVersion }),
    });
  },
  decode(data: Uint8Array): Tokens {
    const object = asObject(decodeJSONBytes(data));
    return {
      accessToken: requiredField(object, "accessToken", asString),
      expiresAt: requiredField(object, "expiresAt", decodeDate),
      account: requiredField(object, "account", GoogleAccount.decode),
      sub: typeof object.sub === "string" && object.sub.length > 0 ? object.sub : undefined,
      ...(typeof object.sessionID === "string" && object.sessionID.length > 0 ? { sessionID: object.sessionID } : {}),
      ...(typeof object.credentialVersion === "string" && object.credentialVersion.length > 0 ? { credentialVersion: object.credentialVersion } : {}),
    };
  },
};

/** Signs the user in to Google with Google Identity Services' token model and keeps the access token in this device's
 *  secrets store. Only the hidden app-data folder of Drive is requested. */
export class GoogleAuth {
  static readonly userinfoEndpoint = "https://openidconnect.googleapis.com/v1/userinfo";
  /** Renew this many seconds before the access token expires. */
  static readonly refreshMargin = 120;
  /** Google Identity Services doesn't say whether `revoke`'s callback runs when the request fails, so sign-out waits
   *  at most this long for it. */
  static readonly revokeTimeoutMilliseconds = 10_000;

  private readonly config: GoogleAuthConfig;
  private readonly storage: TokenStorage;
  private readonly fetch: Fetch;
  private readonly identity: () => Promise<GoogleOAuth2>;
  private readonly now: () => Date;
  private readonly onSignIn: ((account: GoogleAccount, subject: string) => Promise<void>) | undefined;
  private cached: Tokens | undefined;
  /** A failed local deletion must never make the old credentials usable in this instance. */
  private ignoreStoredTokens = false;
  /** Bumped whenever `cached` is replaced, so a storage read that finishes afterwards doesn't overwrite it. */
  private cacheVersion = 0;
  /** Storage reads and writes run one at a time in the order they were asked for. */
  private storageQueue: Promise<unknown> = Promise.resolve();
  private refreshing: Promise<Tokens> | undefined;
  /** Bumped on every sign-in and sign-out, so a renewal started for an earlier account can tell it's stale. */
  private accountGeneration = 0;
  // The account returned alongside a Drive store identifies its exact sign-in.
  // Keep the subject out of the public JSONCoding email-only account value.
  private readonly accountSignIns = new WeakMap<GoogleAccount, { subject: string; generation: number }>();

  constructor(options: {
    config: GoogleAuthConfig;
    tokenItem: TokenStorage;
    fetch?: Fetch | undefined;
    identity?: () => Promise<GoogleOAuth2>;
    now?: () => Date;
    /** The app can establish device ownership before making credentials available. */
    onSignIn?: (account: GoogleAccount, subject: string) => Promise<void>;
  }) {
    this.config = options.config;
    this.storage = options.tokenItem;
    this.fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.identity = options.identity ?? loadGoogleIdentityServices;
    this.now = options.now ?? (() => new Date());
    this.onSignIn = options.onSignIn;
  }

  get currentAccount(): Promise<GoogleAccount | undefined> {
    return this.tokens().then(
      (tokens) => tokens?.account,
      () => undefined,
    );
  }

  /** Loads Google Identity Services ahead of the first sign-in (call it when the sign-in screen appears), so `signIn()`
   *  can open Google's popup straight away inside the tap. */
  async prepare(signal?: AbortSignal): Promise<void> {
    await this.loadIdentity(signal);
  }

  private loadIdentity(signal?: AbortSignal): Promise<GoogleOAuth2> {
    return withDeadline(() => this.identity(), responseTimeout, signal);
  }

  /** Shows Google's account chooser and consent popup. Call it straight from a tap or click handler: browsers block
   *  popups that don't come from a user gesture, which fails with `GoogleAuthError.popupBlocked`.
   *  Throws `GoogleAuthError.cancelled` if the user closed the popup, or signed out or finished another sign-in before
   *  this one completed. */
  async signIn(signal?: AbortSignal): Promise<GoogleAccount> {
    const generation = this.accountGeneration;
    const oauth2 = await this.loadIdentity(signal);
    const outcome = await this.requestToken(oauth2, { prompt: "select_account" }, signal);
    if (outcome.kind === "nonOAuthError") {
      throw new GoogleAuthError(outcome.type === "popup_failed_to_open" ? { kind: "popupBlocked" } : { kind: "cancelled" });
    }
    const response = outcome.response;
    if (response.error !== undefined) {
      const known = ["access_denied", "interaction_required", "login_required", "consent_required", "invalid_request", "unauthorized_client", "invalid_scope", "server_error", "temporarily_unavailable"];
      throw new GoogleAuthError({ kind: "denied", error: known.includes(response.error) ? response.error : "unknown" });
    }
    const grant = this.grant(response);
    if (!grant) {
      throw new GoogleAuthError({ kind: "accountLookupFailed", status: 200, message: "Google's token response had no access token." });
    }
    // The consent screen lets the user untick Drive and still allow sign-in.
    if (!oauth2.hasGrantedAllScopes(response, GoogleAuthConfig.driveScope)) {
      throw new GoogleAuthError({ kind: "denied", error: "access_denied" });
    }
    const { email, sub } = await this.accountIdentity(grant.accessToken, signal);
    signal?.throwIfAborted();
    const tokens: Tokens = { ...grant, account: { email }, sub, sessionID: newUUID(), credentialVersion: newUUID() };
    if (generation !== this.accountGeneration) throw new GoogleAuthError({ kind: "cancelled" });
    await this.onSignIn?.(tokens.account, sub);
    signal?.throwIfAborted();
    if (generation !== this.accountGeneration) throw new GoogleAuthError({ kind: "cancelled" });
    this.accountGeneration += 1;
    this.refreshing = undefined;
    await this.save(tokens);
    if (generation + 1 !== this.accountGeneration) throw new GoogleAuthError({ kind: "cancelled" });
    return tokens.account;
  }

  /** Forgets the tokens, then revokes access at Google (best effort, so signing out works offline). Forgetting comes
   *  first, so a sign-in that finishes while the revocation is on its way is kept. A failed local deletion throws. */
  async signOut(): Promise<void> {
    const known = this.cached;
    this.cached = undefined;
    this.ignoreStoredTokens = true;
    this.cacheVersion += 1;
    this.accountGeneration += 1;
    this.refreshing = undefined;
    const forgotten = await this.enqueue(async () => {
      const stored = known ? undefined : await this.storage.read().catch(() => undefined);
      const deletion = await this.storage.delete().then(
        () => ({ ok: true } as const),
        (error: unknown) => ({ ok: false, error } as const),
      );
      return { stored, deletion };
    });
    let accessToken = known?.accessToken;
    try {
      if (accessToken === undefined && forgotten.stored !== undefined) accessToken = Tokens.decode(forgotten.stored).accessToken;
    } catch {
      // Unreadable tokens: nothing to revoke.
    }
    if (accessToken !== undefined) {
      try {
        await this.revoke(await this.loadIdentity(), accessToken);
      } catch {
        // Offline or Google's script didn't load: revocation is best effort.
      }
    }
    if (!forgotten.deletion.ok) throw forgotten.deletion.error;
  }

  /** The signed-in account and which sign-in it is, for a Drive store that must stop once it changes. */
  async currentSignIn(): Promise<{ account: GoogleAccount; generation: number }> {
    for (;;) {
      const generation = this.accountGeneration;
      const tokens = await this.tokens();
      if (generation !== this.accountGeneration) continue;
      if (!tokens) throw new RemoteStoreError({ kind: "notSignedIn" });
      // Legacy grants can display the remembered email but cannot establish a
      // Drive store or claim an unowned library until Google verifies identity.
      if (!tokens.sub) throw new RemoteStoreError({ kind: "unauthorized" });
      this.accountSignIns.set(tokens.account, { subject: tokens.sub, generation });
      return { account: tokens.account, generation };
    }
  }

  subjectForAccount(account: GoogleAccount): string | undefined {
    return this.accountSignIns.get(account)?.subject;
  }

  async checkAccount(account: GoogleAccount): Promise<void> {
    const signIn = this.accountSignIns.get(account);
    if (!signIn) throw new RemoteStoreError({ kind: "notSignedIn" });
    await this.checkGeneration(signIn.generation);
  }

  /** Checks the sign-in without requesting a new grant, including changes in another tab. */
  async checkGeneration(generation: number): Promise<void> {
    if (generation !== this.accountGeneration) throw new RemoteStoreError({ kind: "notSignedIn" });
    const tokens = await this.tokens();
    if (!tokens || generation !== this.accountGeneration) throw new RemoteStoreError({ kind: "notSignedIn" });
  }

  /** Like `validAccessToken()`, but only while `generation` is still the current sign-in. */
  async validAccessTokenForGeneration(generation: number, signal?: AbortSignal): Promise<string> {
    if (generation !== this.accountGeneration) throw new RemoteStoreError({ kind: "notSignedIn" });
    const token = await this.validAccessToken(signal);
    if (generation !== this.accountGeneration) throw new RemoteStoreError({ kind: "notSignedIn" });
    return token;
  }

  invalidateAccessTokenForGeneration(generation: number): void {
    if (generation !== this.accountGeneration) return;
    this.invalidateAccessToken();
  }

  /** An access token valid for at least two more minutes, renewed if needed. Throws `RemoteStoreError.notSignedIn`
   *  before sign-in and `.unauthorized` when Google won't renew it without the user (show a Reconnect button that calls
   *  `signIn()`); the account is kept either way. */
  async validAccessToken(signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted();
    const generation = this.accountGeneration;
    const tokens = await abortable(() => this.tokens(), signal);
    if (!tokens || generation !== this.accountGeneration) throw new RemoteStoreError({ kind: "notSignedIn" });
    if (!tokens.sub) throw new RemoteStoreError({ kind: "unauthorized" });
    if ((tokens.expiresAt.getTime() - this.now().getTime()) / 1000 > GoogleAuth.refreshMargin) return tokens.accessToken;
    // Cancelling one caller must not cancel the renewal shared with other callers.
    const renewed = await abortable(() => this.refresh(), signal);
    if (generation !== this.accountGeneration) throw new RemoteStoreError({ kind: "notSignedIn" });
    return renewed.accessToken;
  }

  /** Drive rejected the current access token: the next `validAccessToken()` renews it. */
  invalidateAccessToken(): void {
    if (this.cached) this.cached = { ...this.cached, expiresAt: new Date(-8.64e15) };
  }

  private refresh(): Promise<Tokens> {
    if (this.refreshing) return this.refreshing;
    const task: Promise<Tokens> = this.performRefresh().finally(() => {
      if (this.refreshing === task) this.refreshing = undefined;
    });
    this.refreshing = task;
    return task;
  }

  /** Asks Google for a new token for the same account without showing anything. Google answers with an error when it
   *  needs the user (signed out of Google, consent withdrawn), and browsers may block the hidden popup outside a tap;
   *  both are `unauthorized`. */
  private async performRefresh(): Promise<Tokens> {
    const generation = this.accountGeneration;
    const tokens = await this.tokens();
    if (!tokens || generation !== this.accountGeneration) throw new RemoteStoreError({ kind: "notSignedIn" });
    if (!tokens.sub) throw new RemoteStoreError({ kind: "unauthorized" });
    const oauth2 = await this.loadIdentity();
    if (generation !== this.accountGeneration) throw new RemoteStoreError({ kind: "notSignedIn" });
    const outcome = await this.requestToken(oauth2, { prompt: "none", login_hint: tokens.sub });
    if (generation !== this.accountGeneration) throw new RemoteStoreError({ kind: "notSignedIn" });
    if (outcome.kind !== "response" || outcome.response.error !== undefined ||
        !oauth2.hasGrantedAllScopes(outcome.response, GoogleAuthConfig.driveScope)) {
      throw new RemoteStoreError({ kind: "unauthorized" });
    }
    const grant = this.grant(outcome.response);
    if (!grant) throw new RemoteStoreError({ kind: "unauthorized" });
    // A login hint is not proof of identity. Verify the new grant before saving or returning it.
    let identity: { email: string; sub: string };
    try {
      identity = await this.accountIdentity(grant.accessToken);
    } catch (error) {
      if (generation !== this.accountGeneration) throw new RemoteStoreError({ kind: "notSignedIn" });
      if (error instanceof GoogleAuthError) throw new RemoteStoreError({ kind: "unauthorized" });
      throw error;
    }
    // The student signed out or into another account while this renewal was in flight.
    if (generation !== this.accountGeneration) throw new RemoteStoreError({ kind: "notSignedIn" });
    if (identity.sub !== tokens.sub) throw new RemoteStoreError({ kind: "unauthorized" });
    await this.checkGeneration(generation);
    if (generation !== this.accountGeneration) throw new RemoteStoreError({ kind: "notSignedIn" });
    const renewed: Tokens = { ...tokens, ...grant, credentialVersion: newUUID() };
    // Another tab may change the stored credentials between the check above and this write.
    const stillSignedIn = (stored: Uint8Array | undefined): boolean => {
      try {
        if (stored === undefined) return false;
        const current = Tokens.decode(stored);
        return current.sub === tokens.sub && current.sessionID === tokens.sessionID &&
          current.credentialVersion === tokens.credentialVersion && current.accessToken === tokens.accessToken;
      } catch {
        return false;
      }
    };
    const saved = await this.save(renewed, stillSignedIn);
    if (generation !== this.accountGeneration) throw new RemoteStoreError({ kind: "notSignedIn" });
    if (!saved) {
      const current = await this.tokens();
      if (!current || generation !== this.accountGeneration) throw new RemoteStoreError({ kind: "notSignedIn" });
      if ((current.expiresAt.getTime() - this.now().getTime()) / 1000 <= GoogleAuth.refreshMargin) {
        throw new RemoteStoreError({ kind: "unauthorized" });
      }
      return current;
    }
    return renewed;
  }

  private async tokens(): Promise<Tokens | undefined> {
    if (this.ignoreStoredTokens) return undefined;
    const version = this.cacheVersion;
    const data = await this.enqueue(() => this.storage.read());
    if (this.ignoreStoredTokens) return undefined;
    if (version !== this.cacheVersion) return this.cached;
    const stored = data === undefined ? undefined : Tokens.decode(data);
    // IndexedDB is shared by tabs. A new sign-in ends this session; renewal only replaces its grant.
    // Keep the locally invalidated expiry when nothing changed.
    if (this.cached && (!stored || stored.sub !== this.cached.sub || stored.account.email !== this.cached.account.email ||
        stored.sessionID !== this.cached.sessionID)) {
      this.accountGeneration += 1;
      this.cacheVersion += 1;
      this.refreshing = undefined;
      this.cached = stored;
    } else if (!this.cached || stored?.accessToken !== this.cached.accessToken ||
        stored?.credentialVersion !== this.cached.credentialVersion) {
      this.cached = stored;
    }
    return this.cached;
  }

  /** Saves `tokens`, or with `isCurrent` only over credentials it accepts. Returns whether they were saved. */
  private async save(tokens: Tokens, isCurrent?: (stored: Uint8Array | undefined) => boolean): Promise<boolean> {
    const previous = this.cached;
    this.cached = tokens;
    this.cacheVersion += 1;
    try {
      const data = Tokens.encode(tokens);
      const saved = await this.enqueue(async () => {
        if (!isCurrent) {
          await this.storage.write(data);
          return true;
        }
        return this.storage.replace(data, isCurrent);
      });
      if (this.cached === tokens) {
        if (saved) this.ignoreStoredTokens = false;
        else this.cached = previous;
      }
      return saved;
    } catch (error) {
      if (this.cached === tokens) this.cached = previous;
      throw error;
    }
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.storageQueue.then(operation);
    this.storageQueue = result.catch(() => undefined);
    return result;
  }

  // Google Identity Services calls

  /** One token client per request, so a sign-in and a renewal in flight at once each get their own answer. */
  private requestToken(oauth2: GoogleOAuth2, override: OverridableTokenClientConfig, signal?: AbortSignal): Promise<TokenOutcome> {
    return withDeadline(() => new Promise<TokenOutcome>((resolve) => {
      const client = oauth2.initTokenClient({
        client_id: this.config.clientID,
        scope: GoogleAuthConfig.scopes,
        callback: (response) => resolve({ kind: "response", response }),
        error_callback: (error) => resolve({ kind: "nonOAuthError", type: error.type }),
      });
      client.requestAccessToken(override);
    }), override.prompt === "none" ? responseTimeout : interactiveTimeout, signal);
  }

  private grant(response: TokenResponse): { accessToken: string; expiresAt: Date } | undefined {
    const expiresIn = Number(response.expires_in);
    if (!response.access_token || response.expires_in === undefined || !Number.isFinite(expiresIn)) return undefined;
    return { accessToken: response.access_token, expiresAt: new Date(this.now().getTime() + expiresIn * 1000) };
  }

  private revoke(oauth2: GoogleOAuth2, accessToken: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, GoogleAuth.revokeTimeoutMilliseconds);
      try {
        oauth2.revoke(accessToken, () => {
          clearTimeout(timer);
          resolve();
        });
      } catch (error) {
        clearTimeout(timer);
        reject(error);
      }
    });
  }

  /** The token model gives no ID token; userinfo supplies the stable subject and display email. */
  private async accountIdentity(accessToken: string, signal?: AbortSignal): Promise<{ email: string; sub: string }> {
    let status: number;
    let text: string;
    try {
      const response = await requestBytes(this.fetch, GoogleAuth.userinfoEndpoint, { headers: { Authorization: `Bearer ${accessToken}` } }, signal);
      status = response.status;
      text = new TextDecoder().decode(response.data);
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof GoogleTimeoutError) throw error;
      throw new RemoteStoreError({ kind: "network", message: "Couldn't read Google's account details." });
    }
    if (status < 200 || status >= 300) throw new GoogleAuthError({ kind: "accountLookupFailed", status, message: "Google rejected the account lookup." });
    let email: unknown;
    let sub: unknown;
    try {
      const body: unknown = JSON.parse(text);
      if (typeof body === "object" && body !== null) {
        if ("email" in body) email = body.email;
        if ("sub" in body) sub = body.sub;
      }
    } catch {
      // Handled below.
    }
    if (typeof email !== "string" || email === "") {
      throw new GoogleAuthError({ kind: "accountLookupFailed", status, message: "Google's account details had no email." });
    }
    if (typeof sub !== "string" || sub === "") {
      throw new GoogleAuthError({ kind: "accountLookupFailed", status, message: "Google's account details had no subject." });
    }
    return { email, sub };
  }
}
