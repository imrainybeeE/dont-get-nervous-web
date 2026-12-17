import { SpeechIOError, type SpeechIOErrorReason } from "../../../src/SpeechIO/index.ts";
import { ProviderError, type ProviderErrorReason } from "../../../src/CoachAgent/index.ts";
import {
  DocumentError, SecretVaultError, RemoteStoreError, StorageError, BackupError,
  type DocumentErrorReason, type SecretVaultErrorReason, type RemoteStoreErrorReason, type StorageErrorReason,
} from "../../../src/Storage/index.ts";
import { ImportError, type ImportErrorReason } from "../../../src/ScriptImport/index.ts";
import { GoogleAuthError, GoogleTimeoutError, type GoogleAuthErrorReason } from "../../../src/GoogleSync/index.ts";
import type { AccountSwitchState } from "../backend/Backend.ts";
import { freeAIProviders } from "../backend/builtInAI.ts";

/** The view binds these to its own controls. No action is performed by this module. */
export type MessageAction =
  | "retry" | "dismiss" | "allowMicrophone" | "installSpeechModel" | "openSettings.speech"
  | "openSettings.ai" | "refreshDocuments" | "openDeletedItems" | "editTitle" | "reviewDraft"
  | "reviewProposal" | "chooseFile" | "signIn" | "retrySync" | "reviewAccountSwitch"
  | "closeOtherTabs" | "allowFreeAI";

/** The Settings screen an action sends the student to, or undefined when it isn't a settings action. */
export function settingsHash(action: MessageAction): string | undefined {
  switch (action) {
    case "openSettings.ai": return "#/settings/ai/mode";
    case "openSettings.speech": return "#/settings/rehearsal/speech";
    case "signIn": case "reviewAccountSwitch": return "#/settings/account";
    default: return undefined;
  }
}

export interface StudentMessage {
  readonly text: string;
  readonly fix: string;
  readonly action: MessageAction;
}

/** The fix to show beside a button: nothing when it only repeats the button ("Try again." above Try again). */
export function fixBeside(message: StudentMessage, button: string): string | undefined {
  return message.fix.replace(/\.$/, "") === button ? undefined : message.fix;
}

// A new backend reason must be handled explicitly. Never show exception payloads,
// which can contain private material or messages written by external services.
function unhandled(kind: never): never {
  throw new Error("Unhandled message reason: " + kind);
}

/** A rehearsal reports its speech errors only as SpeechIOError's description text (RehearsalSession.errorMessage),
 *  some of which carry platform wording. Recognise the core's own descriptions and answer in the app's words;
 *  anything else gets the generic recognition message, never the raw text. */
export function rehearsalErrorMessage(description: string): StudentMessage {
  const placeholder = "\u0000";
  for (const kind of ["microphonePermissionDenied", "modelNotInstalled", "unsupportedLocale", "noRecognizer", "onDeviceUnavailable", "needsConsent", "serviceNotAllowed"] as const) {
    const [before, after = ""] = new SpeechIOError({ kind, locale: placeholder } as SpeechIOErrorReason).message.split(placeholder);
    const matches = after ? description.startsWith(before!) && description.endsWith(after) : description === before;
    if (matches) return speechMessage({ kind, locale: "" } as SpeechIOErrorReason);
  }
  return speechMessage({ kind: "recognizer", message: "" });
}

export function speechMessage(reason: SpeechIOErrorReason): StudentMessage {
  const kind = reason.kind;
  switch (kind) {
    case "microphonePermissionDenied": return { text: "Microphone access was denied.", fix: "Allow the microphone for this site in your browser's settings. On an iPad: Settings › Apps › Safari › Microphone.", action: "allowMicrophone" };
    case "modelNotInstalled": return { text: "Speech recognition for this language isn't installed.", fix: "Download it to practise on this device.", action: "installSpeechModel" };
    case "unsupportedLocale": return { text: "This browser can't recognise speech in this language.", fix: "Try another browser that supports your language.", action: "dismiss" };
    case "audioEngine": return { text: "Something went wrong with the audio.", fix: "Check your microphone or speakers, then try again.", action: "retry" };
    case "recognizer": return { text: "Speech recognition didn't work as expected.", fix: "Try again, and check your internet connection. If it keeps failing, rehearse in Safari or Chrome.", action: "retry" };
    case "noRecognizer": return { text: "This browser can't recognise speech.", fix: "Try a browser that supports speech recognition.", action: "dismiss" };
    case "onDeviceUnavailable": return { text: "This browser can't recognise this language on your device.", fix: "Review your speech settings, or try another browser.", action: "openSettings.speech" };
    case "serviceNotAllowed": return { text: "This browser isn't allowed to recognise speech.", fix: "Rehearse in Safari or Chrome. If Safari says this too, allow it in System Settings › Privacy & Security › Speech Recognition.", action: "dismiss" };
    case "needsConsent": return { text: "Speech recognition on this device isn't available.", fix: "Choose whether to use your browser's online speech service. Audio may go to Apple or Google.", action: "openSettings.speech" };
    case "unsupported": return { text: "This browser doesn't support this audio feature.", fix: "Try another browser.", action: "dismiss" };
    case "undecodableRecording": return { text: "This browser couldn't play the recording.", fix: "Try opening the recording in another browser or on another device.", action: "dismiss" };
  }
  return unhandled(kind);
}

export function providerMessage(reason: ProviderErrorReason): StudentMessage {
  const kind = reason.kind;
  switch (kind) {
    case "missingKey": return freeAIProviders().length ? providerMessage({ kind: "noneEnabled" })
      : { text: "The AI needs an access key.", fix: "Add a key in AI settings.", action: "openSettings.ai" };
    case "invalidKey": return freeAIProviders().length
      ? { text: "The AI service couldn't sign in.", fix: "If you added your own key, check it in AI settings. If not, the free AI should be back soon.", action: "openSettings.ai" }
      : { text: "The AI service didn't accept the access key.", fix: "Check the key in AI settings.", action: "openSettings.ai" };
    case "noneEnabled": return freeAIProviders().length
      ? { text: "The AI is off on this device.", fix: "Turn on the free AI to use it. Your script and messages go to Anthropic's Claude to answer.", action: "allowFreeAI" }
      : { text: "No AI service is turned on.", fix: "Choose an AI service in settings.", action: "openSettings.ai" };
    case "offline": return { text: "The AI needs an internet connection.", fix: "Check your connection, then try again.", action: "retry" };
    case "connectionLost": return { text: "The connection dropped.", fix: "Check your internet and try again.", action: "retry" };
    case "noPrivateEndpoint": return { text: "This AI service couldn't answer within your privacy settings.", fix: "Try again later or choose another AI service in settings.", action: "openSettings.ai" };
    case "providerNotAllowed": return { text: "This AI service is no longer allowed on this device.", fix: "Review which AI services are allowed in settings.", action: "openSettings.ai" };
    // The free AI's proxy (functions/api/claude.ts) names "the app's Claude" when it stops for the day.
    case "usageExhausted": return freeAIProviders().length && /the app's Claude/i.test(reason.message)
      ? { text: "The free AI has used up today's turns.", fix: "It's free again tomorrow. To keep going now, add your own key in AI settings.", action: "openSettings.ai" }
      : { text: "Your AI usage allowance has run out.", fix: "Check your AI usage limits or choose another AI service in settings.", action: "openSettings.ai" };
    case "refused": return { text: "The AI couldn't help with that request.", fix: "Try asking a different question about your speech.", action: "dismiss" };
    case "badResponse": return { text: "The AI sent a reply we couldn't use.", fix: "Try again.", action: "retry" };
    case "rateLimited": return { text: "The AI has received too many requests.", fix: "It usually clears within a minute.", action: "retry" };
    case "overloaded": return { text: "The AI service is busy.", fix: "It usually clears within a minute.", action: "retry" };
    case "tryAgainLater": return { text: "The AI is unavailable for now.", fix: "It may be back in a few minutes.", action: "retry" };
    case "timeout": return { text: "The AI took too long to reply.", fix: "Try again.", action: "retry" };
    case "http": return { text: "The AI service couldn't complete your request.", fix: "If it keeps happening, check AI settings.", action: "retry" };
  }
  return unhandled(kind);
}

export function storageMessage(reason: StorageErrorReason): StudentMessage {
  const kind = reason.kind;
  switch (kind) {
    case "notFound": return { text: "This item couldn't be found.", fix: "Refresh your work and check whether it's still there.", action: "refreshDocuments" };
    case "noAudio": return { text: "There's no audio for this rehearsal.", fix: "You can still look at the rehearsal report.", action: "dismiss" };
    case "proposalNotPending": return { text: "This suggestion has already been accepted or rejected.", fix: "Review the current suggestions.", action: "reviewProposal" };
    case "proposalNoLongerApplies": return { text: "This suggestion no longer matches your speech.", fix: "Review your current speech before asking for another suggestion.", action: "reviewProposal" };
  }
  return unhandled(kind);
}

export function documentMessage(reason: DocumentErrorReason): StudentMessage {
  switch (reason) {
    case "notFound": return { text: "This document or tab couldn't be found.", fix: "Refresh your work and look for it again.", action: "refreshDocuments" };
    case "deleted": return { text: "This document or tab has been deleted.", fix: "Look in deleted items to restore it.", action: "openDeletedItems" };
    case "staleOwner": return { text: "This tab has moved since you opened it.", fix: "Refresh your work and find the tab again.", action: "refreshDocuments" };
    case "invalidOrder": return { text: "These tabs couldn't be put in that order.", fix: "Refresh the tabs before trying again.", action: "refreshDocuments" };
    case "staleOrder": return { text: "The tabs have changed since you opened them.", fix: "Refresh the tabs before trying again.", action: "refreshDocuments" };
    case "invalidTitle": return { text: "This title can't be used.", fix: "Try a shorter title.", action: "editTitle" };
    case "invalidUndo": return { text: "This change can no longer be undone.", fix: "Look in deleted items for anything you want to restore.", action: "openDeletedItems" };
    case "pendingData": return { text: "Some of this work isn't available yet.", fix: "If you use Google Drive, try syncing again.", action: "retrySync" };
    case "migrationFailed": return { text: "The app couldn't open your work in its current format.", fix: "Try again. If it still won't open, ask for help.", action: "retry" };
    case "persistenceFailed": return { text: "The app couldn't finish saving or loading your work.", fix: "Keep a copy of any unsaved text, check your device storage and try again.", action: "retry" };
    case "corruptRecord": return { text: "Some saved work couldn't be read.", fix: "Try syncing again if you use Google Drive, or ask for help.", action: "retrySync" };
    case "clockOverflow": return { text: "The app couldn't set a date for this change.", fix: "Check your device's date and time, then try again.", action: "retry" };
    case "staleDraft": return { text: "This draft has changed since you opened it.", fix: "Keep a copy of your unsaved text and review the latest draft.", action: "reviewDraft" };
  }
  return unhandled(reason);
}

export function importMessage(reason: ImportErrorReason): StudentMessage {
  const kind = reason.kind;
  switch (kind) {
    case "unsupported": return { text: "This type of file can't be imported.", fix: "Choose a text, Word, PDF, RTF or web page file.", action: "chooseFile" };
    case "unreadable": return { text: "The app couldn't read this file.", fix: "Check that it opens, remove any password and try again, or copy the text into your speech.", action: "chooseFile" };
    case "empty": return { text: "No speech text was found.", fix: "Choose a file with readable text or paste your speech.", action: "chooseFile" };
  }
  return unhandled(kind);
}

export function secretVaultMessage(reason: SecretVaultErrorReason): StudentMessage {
  const kind = reason.kind;
  switch (kind) {
    case "unavailable": return { text: "This browser can't access saved sign-in details or AI keys.", fix: "Try a regular browser window with local storage allowed.", action: "dismiss" };
    case "failed": return { text: "The app couldn't access or change saved sign-in details or AI keys.", fix: "Try again.", action: "retry" };
  }
  return unhandled(kind);
}

export function googleAuthMessage(reason: GoogleAuthErrorReason): StudentMessage {
  const kind = reason.kind;
  switch (kind) {
    case "cancelled": return { text: "Google sign-in was cancelled.", fix: "Sign in again whenever you're ready.", action: "signIn" };
    case "denied": return { text: "Google Drive access wasn't granted.", fix: "To sync your work, sign in and allow Drive access.", action: "signIn" };
    case "popupBlocked": return { text: "Your browser blocked the Google sign-in window.", fix: "Allow pop-ups for this app, then sign in again.", action: "signIn" };
    case "accountLookupFailed": return { text: "The app couldn't check which Google account signed in.", fix: "Try signing in again.", action: "signIn" };
  }
  return unhandled(kind);
}

const driveTimeoutText = "Google Drive isn't responding, your work is saved on this device";

export function driveTimeoutMessage(): StudentMessage {
  return { text: driveTimeoutText, fix: "Try syncing again later.", action: "retrySync" };
}

/** SyncEngine currently exposes network failures as strings. Only recognise the
 * known timeout message; arbitrary network details are never displayed. */
export function syncNetworkMessage(detail: string): StudentMessage {
  if (detail === driveTimeoutText + ".") return driveTimeoutMessage();
  return { text: "The app couldn't connect to Google Drive.", fix: "Check your internet connection and try syncing again.", action: "retrySync" };
}

export function remoteStoreMessage(reason: RemoteStoreErrorReason): StudentMessage {
  switch (reason.kind) {
    case "notSignedIn": return { text: "You're not signed in to Google Drive.", fix: "Sign in to sync your work.", action: "signIn" };
    case "unauthorized": return { text: "Google Drive no longer accepts this sign-in.", fix: "Sign in again to sync your work.", action: "signIn" };
    case "quotaExceeded": return { text: "Google Drive has reached a storage or usage limit.", fix: "Check your Drive storage or try syncing later.", action: "retrySync" };
    case "notFound": return { text: "A file couldn't be found on Google Drive.", fix: "Try syncing again.", action: "retrySync" };
    case "network": return syncNetworkMessage(reason.message);
    case "server": return { text: "Google Drive couldn't complete a request.", fix: "Try syncing again later.", action: "retrySync" };
  }
  return unhandled(reason);
}

/** The account dialog must show the intended account and retain its confirmation
 * separately. A message never authorises a transfer or device removal. */
export function accountSwitchMessage(state: AccountSwitchState): StudentMessage {
  const status = state.status;
  switch (status) {
    case "choiceRequired": return {
      text: "Sync is paused until you decide what to do with the work on this device.",
      fix: "Keep it on this device, sync it to the selected account, or remove it from this device and start fresh.",
      action: "reviewAccountSwitch",
    };
    case "localOnly": return {
      text: "Your work is staying on this device. Sync is paused.",
      fix: "Review your account choices if you want to sync again.",
      action: "reviewAccountSwitch",
    };
  }
  return unhandled(status);
}

export function deviceRemovalBlockedMessage(): StudentMessage {
  return { text: "Removal of work from this device hasn't finished.", fix: "Close other tabs or windows of this app so removal can finish.", action: "closeOtherTabs" };
}

/** Entry point for caught exceptions. Unknown and untyped errors get safe copy. */
export function messageForError(error: unknown): StudentMessage {
  if (error instanceof SpeechIOError) return speechMessage(error.reason);
  if (error instanceof ProviderError) return providerMessage(error.reason);
  if (error instanceof StorageError) return storageMessage(error.reason);
  if (error instanceof DocumentError) return documentMessage(error.reason);
  if (error instanceof ImportError) return importMessage(error.reason);
  if (error instanceof GoogleAuthError) return googleAuthMessage(error.reason);
  if (error instanceof GoogleTimeoutError) return driveTimeoutMessage();
  if (error instanceof RemoteStoreError) return remoteStoreMessage(error.reason);
  if (error instanceof SecretVaultError) return secretVaultMessage(error.reason);
  if (error instanceof BackupError) return { text: "The backup couldn't be completed.", fix: "Check the backup file or available storage, then try again.", action: "retry" };
  // The browser refused storage itself (a private window, blocked site data, or a full disk).
  const name = error instanceof Error || (typeof DOMException !== "undefined" && error instanceof DOMException) ? (error as { name: string }).name : undefined;
  if (name === "QuotaExceededError") return { text: "This device has no room left for the app's data.", fix: "Free up some space, then try again.", action: "retry" };
  if (name === "SecurityError" || name === "InvalidStateError" || name === "UnknownError")
    return { text: "This browser isn't letting the app keep your speeches here.", fix: "Private browsing or blocked site data can cause this. Open the app in a normal window, or allow this site to store data, then try again.", action: "retry" };
  return { text: "Something went wrong.", fix: "Try again. If it keeps happening, ask for help.", action: "retry" };
}
