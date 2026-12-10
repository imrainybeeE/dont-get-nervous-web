import { ScriptLanguage } from "../../../src/ScriptModel/index.ts";
import type { FadeSettings } from "../data/settings.ts";

export const languages = [
  { value: "en", label: "English" },
  { value: "ms", label: "Malay" },
  { value: "zh", label: "Mandarin" },
] as const;

// Malay has one recognition accent (ms-MY), so it gets no choice.
export const accents = {
  en: {
    label: "English accent",
    options: [{ value: "en-SG", label: "Malaysian" }, { value: "en-GB", label: "British" }, { value: "en-US", label: "American" }],
    note: "Malaysian uses Singapore English recognition, the closest one browsers offer.",
  },
  zh: {
    label: "Mandarin accent",
    options: [{ value: "zh-CN", label: "Mainland" }, { value: "zh-TW", label: "Taiwan" }],
    note: undefined,
  },
} as const;

export function accentValue(chosen: Readonly<Record<string, string>>, language: ScriptLanguage): string {
  return chosen[language] ?? ScriptLanguage.defaultLocaleIdentifier(language);
}

export const fadeStyles: readonly { value: FadeSettings["style"]; label: string; description: string }[] = [
  { value: "firstLettersThenBlank", label: "First letter, then gone", description: "Each word shrinks to its first letter, then disappears." },
  { value: "wordsVanish", label: "Straight to gone", description: "Words disappear without the first-letter step." },
  { value: "keyWordsLast", label: "Key words last", description: "Small words fade first; the words that carry meaning stay longer." },
  { value: "wholeLines", label: "Whole sentences", description: "A sentence fades only once you know every word in it." },
];

export const retention = [
  { value: "7", label: "After 7 days" },
  { value: "30", label: "After 30 days" },
  { value: "never", label: "Never" },
] as const;
export function retentionOptions(days: number | undefined): { value: string; label: string }[] {
  const value = retentionValue(days);
  const known = retention.some(option => option.value === value);
  return known ? [...retention] : [...retention, { value, label: value === "0" ? "At the next sync" : `After ${value} days` }];
}
export const retentionValue = (days: number | undefined) => days === undefined ? "never" : String(days);
export const retentionDays = (value: string) => value === "never" ? undefined : Number(value);
