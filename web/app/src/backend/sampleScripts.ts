import type { ScriptLanguage } from "../../../src/ScriptModel/index.ts";
import english from "../../../../samples/pitch-en.txt?raw";
import malay from "../../../../samples/pitch-ms.txt?raw";
import mandarin from "../../../../samples/pitch-zh.txt?raw";

export const sampleScripts: readonly { title: string; body: string; language: ScriptLanguage }[] = [
  { title: "Sample pitch (English)", body: english, language: "en" },
  { title: "Contoh ucapan (Bahasa Melayu)", body: malay, language: "ms" },
  { title: "演讲范例（中文）", body: mandarin, language: "zh" },
];
