// The Drive stub is a fake `fetch`, and the
// sign-in popup is a fake Google Identity Services (`FakeIdentity`).
import { expect } from "vitest";
import type {
  GoogleOAuth2,
  OverridableTokenClientConfig,
  RevocationResponse,
  TokenClient,
  TokenClientConfig,
  TokenResponse,
  TokenStorage,
} from "../../src/GoogleSync/GoogleAuth.ts";
import { RemoteStoreError, type RemoteStoreErrorReason } from "../../src/Storage/index.ts";

export interface StubResponse {
  status?: number;
  body?: Uint8Array | string;
  /** fetch rejects with a TypeError, as it does offline. */
  failure?: boolean;
}

export const StubResponse = {
  json(text: string, status = 200): StubResponse {
    return { status, body: text };
  },
  driveError(status: number, reason: string, message = "Drive says no"): StubResponse {
    return StubResponse.json(`{"error":{"code":${status},"message":"${message}","errors":[{"domain":"usageLimits","reason":"${reason}"}]}}`, status);
  },
};

export interface SentRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Uint8Array | undefined;
}

/** Answers every request with the next queued response and records what was sent. */
export class Stub {
  readonly requests: SentRequest[] = [];
  private readonly responses: StubResponse[];

  constructor(responses: StubResponse[] = []) {
    this.responses = [...responses];
  }

  get remaining(): number {
    return this.responses.length;
  }

  enqueue(responses: StubResponse[]): void {
    this.responses.push(...responses);
  }

  readonly fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const body = init.body;
    this.requests.push({
      url,
      method: init.method ?? "GET",
      headers: { ...(init.headers as Record<string, string> | undefined) },
      body: body instanceof Uint8Array ? body : undefined,
    });
    const response = this.responses.shift() ?? StubResponse.json("no stub left", 599);
    if (response.failure) throw new TypeError("fetch failed: The Internet connection appears to be offline.");
    const status = response.status ?? 200;
    const content = typeof response.body === "string" ? new TextEncoder().encode(response.body) : (response.body ?? new Uint8Array());
    return new Response(status === 204 ? null : new Uint8Array(content), { status });
  };
}

export interface TokenRequest {
  config: TokenClientConfig;
  override: OverridableTokenClientConfig | undefined;
  respond(response: TokenResponse): void;
  failOutsideOAuth(type: string): void;
}

export type IdentityAnswer = TokenResponse | { nonOAuthError: string };

/** Google Identity Services' `google.accounts.oauth2`: each token request takes the next queued answer, or waits for
 *  the test to answer it when none is queued. Answers arrive on a later task, as Google's popup does. */
export class FakeIdentity implements GoogleOAuth2 {
  readonly requests: TokenRequest[] = [];
  readonly revoked: string[] = [];
  private readonly answers: IdentityAnswer[] = [];
  /** Held revocations: call to let Google answer. */
  readonly heldRevocations: (() => void)[] = [];
  holdRevocations = false;
  /** Rejects loading Google's script, as happens offline. */
  offline = false;

  constructor(answers: IdentityAnswer[] = []) {
    this.answers.push(...answers);
  }

  enqueue(answers: IdentityAnswer[]): void {
    this.answers.push(...answers);
  }

  readonly load = (): Promise<GoogleOAuth2> =>
    this.offline ? Promise.reject(new RemoteStoreError({ kind: "network", message: "Couldn't load Google sign-in." })) : Promise.resolve(this);

  initTokenClient(config: TokenClientConfig): TokenClient {
    return {
      requestAccessToken: (override) => {
        const request: TokenRequest = {
          config,
          override,
          respond: (response) => setTimeout(() => config.callback(response), 0),
          failOutsideOAuth: (type) => setTimeout(() => config.error_callback?.({ type }), 0),
        };
        this.requests.push(request);
        const answer = this.answers.shift();
        if (answer === undefined) return;
        if ("nonOAuthError" in answer) request.failOutsideOAuth(answer.nonOAuthError);
        else request.respond(answer);
      },
    };
  }

  hasGrantedAllScopes(tokenResponse: TokenResponse, firstScope: string, ...restScopes: string[]): boolean {
    const granted = (tokenResponse.scope ?? "").split(" ");
    return [firstScope, ...restScopes].every((scope) => granted.includes(scope));
  }

  revoke(accessToken: string, done?: (response: RevocationResponse) => void): void {
    this.revoked.push(accessToken);
    const answer = (): void => done?.({ successful: true });
    if (this.holdRevocations) this.heldRevocations.push(answer);
    else setTimeout(answer, 0);
  }
}

export const grantedScopes = "https://www.googleapis.com/auth/drive.appdata openid https://www.googleapis.com/auth/userinfo.email";

export function tokenResponse(accessToken: string, expiresIn: number | string = 3600, scope = grantedScopes): TokenResponse {
  return { access_token: accessToken, expires_in: expiresIn, scope, token_type: "Bearer" };
}

export function userinfo(email: string): StubResponse {
  return StubResponse.json(`{"sub":"1234","email":"${email}","email_verified":true}`);
}

export class MemoryTokenStorage implements TokenStorage {
  data: Uint8Array | undefined;
  async read(): Promise<Uint8Array | undefined> {
    return this.data;
  }
  async write(value: Uint8Array): Promise<void> {
    this.data = value;
  }
  async delete(): Promise<void> {
    this.data = undefined;
  }
  /** Runs just before `replace` checks and writes; a test can pause there to let another tab act. */
  beforeReplace: (() => Promise<void>) | undefined;
  async replace(value: Uint8Array, isCurrent: (stored: Uint8Array | undefined) => boolean): Promise<boolean> {
    await this.beforeReplace?.();
    if (!isCurrent(this.data)) return false;
    this.data = value;
    return true;
  }
}

export class TestClock {
  now = new Date(1_800_000_000_000);
  advance(seconds: number): void {
    this.now = new Date(this.now.getTime() + seconds * 1000);
  }
}

/** Lets queued timers and promise callbacks run. */
export async function settle(rounds = 5): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

export async function caught(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (error: unknown) => error,
  );
}

export async function expectRemoteStoreError(promise: Promise<unknown>, reason?: RemoteStoreErrorReason): Promise<void> {
  const error = await caught(promise);
  expect(error).toBeInstanceOf(RemoteStoreError);
  if (reason) expect((error as RemoteStoreError).reason).toEqual(reason);
}

export function queryItems(url: string): Record<string, string> {
  return Object.fromEntries(new URL(url).searchParams);
}

export function bodyText(request: SentRequest): string {
  return new TextDecoder().decode(request.body ?? new Uint8Array());
}

export function driveFileJSON(id: string, name: string, properties = `{"kind":"script"}`, trashed?: boolean): string {
  const trashedField = trashed === undefined ? "" : `,"trashed":${trashed}`;
  return `{"id":"${id}","name":"${name}","modifiedTime":"2026-12-10T10:00:00.123Z","size":"42","appProperties":${properties}${trashedField}}`;
}
