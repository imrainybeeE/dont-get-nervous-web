import type { RecognitionRequest } from "../ScriptTracking/index.ts";
import type { SpeechConsent } from "../Support/LiveCaptureState.ts";
import { describeError, SpeechIOError } from "./SpeechIOError.ts";
import { browserSpeechPlatform, type SpeechAvailability, type SpeechPlatform, type SpeechRecognitionClass } from "./SpeechPlatform.ts";

export type SpeechModelStatus =
  | "unsupportedLocale"
  | "notInstalled"
  | "notYetChecked"
  | "downloading"
  | "installed"
  /** No on-device model for this language, but the browser's cloud recogniser has one (needs `allowCloud`). */
  | "cloudOnly"
  /** The browser has no speech recognition at all. */
  | "noRecognizer";

/** Which on-device speech model serves a script, and whether it is ready on this device. The browser keeps one
 *  recogniser and manages its language packs itself, so transcriber kinds, locale lists and locale reservations
 *  are not needed. */
// Installation visibility is scoped to the browser/site. Do not infer a missing pack from the first masked status.
const attempted = new WeakMap<SpeechRecognitionClass, Set<string>>();

export const SpeechModels = {
  async status(request: RecognitionRequest, platform: SpeechPlatform = browserSpeechPlatform()): Promise<SpeechModelStatus> {
    const recognition = platform.recognition;
    if (!recognition) return "noRecognizer";
    switch (await onDevice(recognition, request.localeIdentifier)) {
      case "available": return "installed";
      case "downloading": return "downloading";
      case "downloadable": return attempted.get(recognition)?.has(request.localeIdentifier) ? "notInstalled" : "notYetChecked";
      case "unavailable":
      case undefined:
        return (await inCloud(recognition, request.localeIdentifier)) ? "cloudOnly" : "unsupportedLocale";
    }
  },

  /** Downloads the model if needed. `progress` gets 0 then 1; browsers report no progress in between. Call it from a
   *  user gesture: the browser refuses a download without one. */
  async install(
    request: RecognitionRequest,
    progress: (fraction: number) => void,
    platform: SpeechPlatform = browserSpeechPlatform(),
  ): Promise<void> {
    const locale = request.localeIdentifier;
    const recognition = platform.recognition;
    if (!recognition) throw new SpeechIOError({ kind: "noRecognizer" });
    if (typeof recognition.install !== "function") throw new SpeechIOError({ kind: "onDeviceUnavailable", locale });
    progress(0);
    let installed: boolean;
    try {
      const locales = attempted.get(recognition) ?? new Set<string>();
      attempted.set(recognition, locales);
      locales.add(locale);
      installed = await recognition.install({ langs: [locale], processLocally: true });
    } catch (error) {
      throw new SpeechIOError({ kind: "recognizer", message: `Could not install the ${locale} speech model: ${describeError(error)}` });
    }
    if (!installed) {
      // install() says only false: the language has no on-device model, or the download was declined or failed.
      if ((await onDevice(recognition, locale)) === "unavailable") throw new SpeechIOError({ kind: "onDeviceUnavailable", locale });
      throw new SpeechIOError({ kind: "recognizer", message: `Could not install the ${locale} speech model.` });
    }
    progress(1);
  },
};

/** How to run the recogniser for this request now, or the reason it cannot run. On-device when the browser has the
 *  language installed; the browser's cloud recogniser only when `allowCloud`. */
export async function readyRecognizer(request: RecognitionRequest, allowCloud: boolean | SpeechConsent, platform: SpeechPlatform): Promise<ReadyRecognizer> {
  const locale = request.localeIdentifier;
  const recognition = platform.recognition;
  if (!recognition) throw new SpeechIOError({ kind: "noRecognizer" });
  const local = await onDevice(recognition, locale);
  if (local === "available") return { recognition, processLocally: true };
  if (allowCloud === true || allowCloud === "allowed") {
    if (await inCloud(recognition, locale)) return { recognition, processLocally: false };
    throw new SpeechIOError({ kind: "unsupportedLocale", locale });
  }
  if (allowCloud === "notAsked" && await inCloud(recognition, locale)) {
    throw new SpeechIOError({ kind: "needsConsent", locale });
  }
  if (local === "downloadable" || local === "downloading") throw new SpeechIOError({ kind: "modelNotInstalled", locale });
  throw new SpeechIOError({ kind: "onDeviceUnavailable", locale });
}

export interface ReadyRecognizer {
  recognition: SpeechRecognitionClass;
  processLocally: boolean;
}

/** On-device availability; undefined where the browser cannot say (no `available`, or it refused). Browsers report
 *  "downloadable" for an installed language until this site has called `install` for it once. */
async function onDevice(recognition: SpeechRecognitionClass, locale: string): Promise<SpeechAvailability | undefined> {
  if (typeof recognition.available !== "function") return undefined;
  try {
    return await recognition.available({ langs: [locale], processLocally: true });
  } catch {
    return undefined;
  }
}

/** Whether the browser's recogniser (cloud or local) has the language. A browser without `available` cannot say, so
 *  it is given the chance and reports an unsupported language when it starts. */
async function inCloud(recognition: SpeechRecognitionClass, locale: string): Promise<boolean> {
  if (typeof recognition.available !== "function") return true;
  try {
    return (await recognition.available({ langs: [locale], processLocally: false })) === "available";
  } catch {
    return false;
  }
}
