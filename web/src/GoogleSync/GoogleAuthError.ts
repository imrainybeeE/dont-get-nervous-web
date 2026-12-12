// Sign-in errors, apart from GoogleAuth.ts so the app can tell them apart without loading Google sign-in.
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
