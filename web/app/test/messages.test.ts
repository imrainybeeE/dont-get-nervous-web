import { describe, expect, test, vi } from "vitest";
import { SpeechIOError, type SpeechIOErrorReason } from "../../src/SpeechIO/index.ts";
import { ProviderError, type ProviderErrorReason } from "../../src/CoachAgent/index.ts";
import {
  BackupError, DocumentError, SecretVaultError, RemoteStoreError, StorageError,
  type DocumentErrorReason, type SecretVaultErrorReason, type RemoteStoreErrorReason, type StorageErrorReason,
} from "../../src/Storage/index.ts";
import { ImportError, type ImportErrorReason } from "../../src/ScriptImport/index.ts";
import { GoogleAuthError, GoogleTimeoutError, type GoogleAuthErrorReason } from "../../src/GoogleSync/index.ts";
import type { AccountSwitchState } from "../src/backend/Backend.ts";
import {
  accountSwitchMessage, deviceRemovalBlockedMessage, rehearsalErrorMessage, documentMessage, driveTimeoutMessage,
  googleAuthMessage, importMessage, secretVaultMessage, messageForError, providerMessage,
  remoteStoreMessage, speechMessage, storageMessage, syncNetworkMessage,
  type MessageAction, type StudentMessage,
} from "../src/data/messages.ts";

const privateDetail = "PRIVATE_TEST_PAYLOAD https://example.invalid/secret";
type Cases<R extends { kind: string }> = {
  [K in R["kind"]]: [R & { kind: K }, MessageAction];
};

const speech = {
  microphonePermissionDenied: [{ kind: "microphonePermissionDenied" }, "allowMicrophone"],
  modelNotInstalled: [{ kind: "modelNotInstalled", locale: privateDetail }, "installSpeechModel"],
  unsupportedLocale: [{ kind: "unsupportedLocale", locale: privateDetail }, "dismiss"],
  audioEngine: [{ kind: "audioEngine", message: privateDetail }, "retry"],
  recognizer: [{ kind: "recognizer", message: privateDetail }, "retry"],
  noRecognizer: [{ kind: "noRecognizer" }, "dismiss"],
  onDeviceUnavailable: [{ kind: "onDeviceUnavailable", locale: privateDetail }, "openSettings.speech"],
  needsConsent: [{ kind: "needsConsent", locale: privateDetail }, "openSettings.speech"],
  serviceNotAllowed: [{ kind: "serviceNotAllowed" }, "dismiss"],
  unsupported: [{ kind: "unsupported", message: privateDetail }, "dismiss"],
  undecodableRecording: [{ kind: "undecodableRecording", message: privateDetail }, "dismiss"],
} satisfies Cases<SpeechIOErrorReason>;

const provider = {
  missingKey: [{ kind: "missingKey" }, "openSettings.ai"],
  invalidKey: [{ kind: "invalidKey" }, "openSettings.ai"],
  noneEnabled: [{ kind: "noneEnabled" }, "openSettings.ai"],
  offline: [{ kind: "offline" }, "retry"],
  connectionLost: [{ kind: "connectionLost" }, "retry"],
  noPrivateEndpoint: [{ kind: "noPrivateEndpoint" }, "openSettings.ai"],
  providerNotAllowed: [{ kind: "providerNotAllowed" }, "openSettings.ai"],
  usageExhausted: [{ kind: "usageExhausted", message: privateDetail }, "openSettings.ai"],
  refused: [{ kind: "refused", message: privateDetail }, "dismiss"],
  badResponse: [{ kind: "badResponse", message: privateDetail }, "retry"],
  rateLimited: [{ kind: "rateLimited", retryAfter: 120 }, "retry"],
  overloaded: [{ kind: "overloaded", retryAfter: 120 }, "retry"],
  tryAgainLater: [{ kind: "tryAgainLater", retryAfter: 120 }, "retry"],
  timeout: [{ kind: "timeout" }, "retry"],
  http: [{ kind: "http", status: 599, message: privateDetail, retryAfter: 120 }, "retry"],
} satisfies Cases<ProviderErrorReason>;

const storage = {
  notFound: [{ kind: "notFound" }, "refreshDocuments"],
  noAudio: [{ kind: "noAudio" }, "dismiss"],
  proposalNotPending: [{ kind: "proposalNotPending" }, "reviewProposal"],
  proposalNoLongerApplies: [{ kind: "proposalNoLongerApplies" }, "reviewProposal"],
} satisfies Cases<StorageErrorReason>;

const document = {
  notFound: "refreshDocuments",
  deleted: "openDeletedItems",
  staleOwner: "refreshDocuments",
  invalidOrder: "refreshDocuments",
  staleOrder: "refreshDocuments",
  invalidTitle: "editTitle",
  invalidUndo: "openDeletedItems",
  pendingData: "retrySync",
  migrationFailed: "retry",
  persistenceFailed: "retry",
  corruptRecord: "retrySync",
  clockOverflow: "retry",
  staleDraft: "reviewDraft",
} satisfies Record<DocumentErrorReason, MessageAction>;

const imports = {
  unsupported: [{ kind: "unsupported", message: privateDetail }, "chooseFile"],
  unreadable: [{ kind: "unreadable", message: privateDetail }, "chooseFile"],
  empty: [{ kind: "empty" }, "chooseFile"],
} satisfies Cases<ImportErrorReason>;

const secretVault = {
  unavailable: [{ kind: "unavailable" }, "dismiss"],
  failed: [{ kind: "failed", name: privateDetail }, "retry"],
} satisfies Cases<SecretVaultErrorReason>;

const googleAuth = {
  cancelled: [{ kind: "cancelled" }, "signIn"],
  denied: [{ kind: "denied", error: privateDetail }, "signIn"],
  popupBlocked: [{ kind: "popupBlocked" }, "signIn"],
  accountLookupFailed: [{ kind: "accountLookupFailed", status: 599, message: privateDetail }, "signIn"],
} satisfies Cases<GoogleAuthErrorReason>;

const remote = {
  notSignedIn: [{ kind: "notSignedIn" }, "signIn"],
  unauthorized: [{ kind: "unauthorized" }, "signIn"],
  quotaExceeded: [{ kind: "quotaExceeded" }, "retrySync"],
  notFound: [{ kind: "notFound" }, "retrySync"],
  network: [{ kind: "network", message: privateDetail }, "retrySync"],
  server: [{ kind: "server", status: 599, message: privateDetail }, "retrySync"],
} satisfies Cases<RemoteStoreErrorReason>;

function checkMessage(message: StudentMessage, expectedAction: MessageAction): void {
  expect(Object.keys(message).sort()).toEqual(["action", "fix", "text"]);
  expect(message.action).toBe(expectedAction);
  for (const copy of [message.text, message.fix]) {
    expect(copy).toBe(copy.trim());
    expect(copy.length).toBeGreaterThan(0);
    expect(copy.length).toBeLessThanOrEqual(150);
    expect(copy).not.toMatch(/PRIVATE_TEST_PAYLOAD|example\.invalid|599|IndexedDB|HTTP|API|OAuth/);
  }
}

function reasonCases<R extends { kind: string }>(
  name: string,
  cases: Cases<R>,
  mapper: (reason: R) => StudentMessage,
  error: (reason: R) => Error,
): void {
  describe(name, () => {
    for (const [reason, action] of Object.values<[R, MessageAction]>(cases)) {
      test(reason.kind, () => {
        const message = mapper(reason);
        checkMessage(message, action);
        expect(messageForError(error(reason))).toEqual(message);
      });
    }
  });
}

reasonCases<SpeechIOErrorReason>("SpeechIOError", speech, speechMessage, reason => new SpeechIOError(reason));
reasonCases<ProviderErrorReason>("ProviderError", provider, providerMessage, reason => new ProviderError(reason));
reasonCases<StorageErrorReason>("StorageError", storage, storageMessage, reason => new StorageError(reason));
reasonCases<ImportErrorReason>("ImportError", imports, importMessage, reason => new ImportError(reason));
reasonCases<SecretVaultErrorReason>("SecretVaultError", secretVault, secretVaultMessage, reason => new SecretVaultError(reason));
reasonCases<GoogleAuthErrorReason>("GoogleAuthError", googleAuth, googleAuthMessage, reason => new GoogleAuthError(reason));
reasonCases<RemoteStoreErrorReason>("RemoteStoreError", remote, remoteStoreMessage, reason => new RemoteStoreError(reason));

describe("DocumentError", () => {
  for (const reason of Object.keys(document) as DocumentErrorReason[]) {
    test(reason, () => {
      const message = documentMessage(reason);
      checkMessage(message, document[reason]);
      expect(messageForError(new DocumentError(reason, { body: privateDetail }))).toEqual(message);
    });
  }
});

const accountStatuses = {
  choiceRequired: "reviewAccountSwitch",
  localOnly: "reviewAccountSwitch",
} satisfies Record<AccountSwitchState["status"], MessageAction>;

describe("account and sync", () => {
  for (const status of Object.keys(accountStatuses) as AccountSwitchState["status"][]) {
    test(status, () => {
      const state = { previousAccount: "old@example.invalid", nextAccount: "new@example.invalid",
        status, confirmation: privateDetail };
      const message = accountSwitchMessage(state);
      checkMessage(message, accountStatuses[status]);
      expect(message.text).toMatch(/sync is paused/i);
      expect(message.text + message.fix).not.toContain("@example.invalid");
      expect(accountSwitchMessage({ ...state, previousAccount: undefined })).toEqual(message);
      expect(accountSwitchMessage({ ...state, previousAccount: state.nextAccount })).toEqual(message);
      if (status === "choiceRequired") {
        expect(message.fix).toContain("Keep it on this device");
        expect(message.fix).toContain("sync it to the selected account");
        expect(message.fix).toContain("remove it from this device");
      }
    });
  }

  test("Drive timeout survives both the exception and the sync report string", () => {
    const error = new GoogleTimeoutError();
    const message = driveTimeoutMessage();
    expect(message).toEqual({
      text: "Google Drive isn't responding, your work is saved on this device",
      fix: "Try syncing again later.", action: "retrySync",
    });
    expect(messageForError(error)).toEqual(message);
    expect(remoteStoreMessage(error.reason)).toEqual(message);
    if (error.reason.kind !== "network") throw new Error("Expected a network error");
    expect(syncNetworkMessage(error.reason.message)).toEqual(message);
    expect(syncNetworkMessage(privateDetail)).not.toEqual(message);
    checkMessage(syncNetworkMessage(privateDetail), "retrySync");
  });

  test("blocked device removal does not claim removal succeeded or invite another wipe", () => {
    expect(deviceRemovalBlockedMessage()).toEqual({
      text: "Removal of work from this device hasn't finished.",
      fix: "Close other tabs or windows of this app so removal can finish.", action: "closeOtherTabs",
    });
  });
});

test("online speech requires a choice and discloses where audio may go", () => {
  const consent = speechMessage({ kind: "needsConsent", locale: "en-GB" });
  expect(consent.fix).toContain("Choose whether");
  expect(consent.fix).toContain("Audio may go to Apple or Google");
  expect(consent.action).toBe("openSettings.speech");
  expect(speechMessage({ kind: "onDeviceUnavailable", locale: "en-GB" }).action).toBe("openSettings.speech");
});

test("privacy and account errors only offer review, never a privacy bypass", () => {
  for (const kind of ["noPrivateEndpoint", "providerNotAllowed"] as const) {
    expect(providerMessage({ kind }).action).toBe("openSettings.ai");
  }
});

test("untyped failures and backup errors never expose raw exception details", () => {
  for (const error of [new Error(privateDetail), privateDetail, null, new BackupError(privateDetail)]) {
    checkMessage(messageForError(error), "retry");
  }
});


test("rehearsal errors arrive as description text; known ones get the app's words, platform text never shows", () => {
  const described = (reason: SpeechIOErrorReason) => rehearsalErrorMessage(new SpeechIOError(reason).message);
  expect(described({ kind: "microphonePermissionDenied" })).toEqual(speechMessage({ kind: "microphonePermissionDenied" }));
  expect(described({ kind: "modelNotInstalled", locale: "ms-MY" }).action).toBe("installSpeechModel");
  expect(described({ kind: "unsupportedLocale", locale: "zh-TW" }).text).toBe("This browser can't recognise speech in this language.");
  expect(described({ kind: "noRecognizer" }).text).toBe("This browser can't recognise speech.");
  expect(described({ kind: "onDeviceUnavailable", locale: "en-SG" }).action).toBe("openSettings.speech");
  for (const reason of [{ kind: "recognizer", message: "network error at wss://private.example/123" }, { kind: "audioEngine", message: "NotReadableError: device busy" }, { kind: "unsupported", message: "raw detail" }] as SpeechIOErrorReason[]) {
    const shown = described(reason);
    expect(shown).toEqual(speechMessage({ kind: "recognizer", message: "" }));
    expect(JSON.stringify(shown)).not.toMatch(/private|NotReadable|raw detail/);
  }
  expect(rehearsalErrorMessage("Something nobody planned for")).toEqual(speechMessage({ kind: "recognizer", message: "" }));
});

test("storage the browser refuses is explained, not 'something went wrong'", () => {
  expect(messageForError(new DOMException("refused", "SecurityError")).text).toBe("This browser isn't letting the app keep your speeches here.");
  expect(messageForError(new DOMException("full", "QuotaExceededError")).text).toBe("This device has no room left for the app's data.");
  expect(messageForError(new Error("anything else")).text).toBe("Something went wrong.");
});

test("with the app's built-in AI, AI that is off offers a one-tap turn-on, and a spent allowance says it comes back", () => {
  vi.stubEnv("VITE_CLAUDE_PROXY", "/api/claude");
  try {
    const off = providerMessage({ kind: "noneEnabled" });
    expect(off.action).toBe("allowFreeAI");
    expect(off.fix).toContain("Anthropic's Claude");
    // A device left with the old free AI (OpenRouter on, no key) is offered the new one, not sent to find a key.
    expect(providerMessage({ kind: "missingKey" })).toEqual(off);
    expect(providerMessage({ kind: "usageExhausted", message: "You've used up today's turns with the app's Claude." }).fix).toContain("free again tomorrow");
    // A student's own key running out is their own allowance, not the free AI's day.
    expect(providerMessage({ kind: "usageExhausted", message: "Your credit balance is too low to access the Anthropic API." }).text).toBe("Your AI usage allowance has run out.");
  } finally { vi.unstubAllEnvs(); }
  expect(providerMessage({ kind: "noneEnabled" }).action).toBe("openSettings.ai");
});

test("a refused speech service and a failing recogniser both point to a browser that works", () => {
  const refused = rehearsalErrorMessage(new SpeechIOError({ kind: "serviceNotAllowed" }).message);
  expect(refused.text).toBe("This browser isn't allowed to recognise speech.");
  expect(refused.fix).toContain("Safari or Chrome");
  expect(refused.fix).toContain("System Settings › Privacy & Security › Speech Recognition");
  expect(speechMessage({ kind: "recognizer", message: "" }).fix).toContain("Safari or Chrome");
});
