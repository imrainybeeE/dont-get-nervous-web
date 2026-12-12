// ScriptImport: turns a text file, Word document, PDF, web page, photos of a printed script, or dictation into a draft
// script. FileImport.ts reads browser files (`File`, or bytes with a name and MIME type): PDFs with pdf.js, loaded
// only when a PDF is imported; RTF and HTML with RichText.ts and its HTMLEntities.ts table; Word documents with
// WordDocument.ts (fflate and XMLReader.ts, no DOM). ImageImport.ts reads photos through the `OCREngine` interface;
// the default `TesseractEngine` loads tesseract.js and its precached language data only when a photo is read.
// DictationImport.ts turns speech into a draft (`fromSpeechSource`). LanguageDetector.ts counts Han characters, then
// common English and Malay words. ImportError.ts is apart so the app's first page doesn't load the importer.
import { fromDictation, fromSpeechSource } from "./DictationImport.ts";
import { fromFile } from "./FileImport.ts";
import { fromImages } from "./ImageImport.ts";
import { fromText } from "./ScriptImporter.ts";

export { ImportedDraft } from "./ScriptImporter.ts";
export { ImportError, type ImportErrorReason } from "./ImportError.ts";
export { LanguageDetector } from "./LanguageDetector.ts";
export type { FileImportOptions, ImportFile } from "./FileImport.ts";
export { TesseractEngine, type ImageImportOptions, type OCREngine, type TextObservation } from "./ImageImport.ts";
export type { Rect } from "./PageLayout.ts";

export const ScriptImporter = { fromText, fromFile, fromImages, fromDictation, fromSpeechSource };
