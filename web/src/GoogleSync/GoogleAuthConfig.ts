
/** The app's Google OAuth client: a "Web application" client in the app's Google Cloud project,
 *  whose app-data folder holds the synced records. Google Identity Services' token model needs no redirect URI;
 *  the page's origin must be one of the client's authorized JavaScript origins instead. */
export interface GoogleAuthConfig {
  /** e.g. "1234-abcd.apps.googleusercontent.com" */
  clientID: string;
}

export const GoogleAuthConfig = {
  /** Only the hidden app-data folder of Drive, plus what Google needs to tell us the account's email. */
  scopes: "https://www.googleapis.com/auth/drive.appdata openid email",
  driveScope: "https://www.googleapis.com/auth/drive.appdata",
} as const;
