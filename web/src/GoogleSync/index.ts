// GoogleSync: Google sign-in and the Drive app-data folder the sync engine uses.
// Sign-in uses Google Identity Services' token model (`loadGoogleIdentityServices` in GoogleAuth.ts): access tokens
// are renewed by asking Google again without a prompt, and the account's email comes from the userinfo endpoint.
// GoogleTransport.ts: browser request and inactivity deadlines, with XHR upload progress for multipart writes.
// GoogleAuthError.ts and GoogleTimeoutError.ts hold the errors apart, so the app's first page doesn't load sign-in.
export { GoogleAuthConfig } from "./GoogleAuthConfig.ts";
export {
  GoogleAccount,
  GoogleAuth,
  GoogleAuthError,
  loadGoogleIdentityServices,
  type GoogleAuthErrorReason,
  type GoogleOAuth2,
  type OverridableTokenClientConfig,
  type RevocationResponse,
  type TokenClient,
  type TokenClientConfig,
  type TokenResponse,
  type TokenStorage,
} from "./GoogleAuth.ts";
export { GoogleDriveRemoteStore, type Fetch } from "./GoogleDriveRemoteStore.ts";
export { GoogleTimeoutError } from "./GoogleTransport.ts";
