import { googleClientID, useAccount } from "../data/account.ts";
import { useAppearance } from "../data/appearance.ts";
import { useSettings } from "../data/settings.ts";
import { builtInOpenRouterKey } from "../backend/builtInAI.ts";
import { modeThemes } from "./modeThemes.ts";
import { providers } from "./ai.ts";
import { fadeStyles, languages } from "./scriptDefaults.ts";
import type { SectionID } from "./navigation.ts";

const schemes = { system: "System", light: "Light", dark: "Dark" } as const;

function AppearanceValue() {
  const state = useAppearance();
  return <>{modeThemes(state)[state.resolvedScheme].name}, {schemes[state.scheme]}</>;
}
function SettingsValue({ id }: { id: Exclude<SectionID, "appearance" | "account"> }) {
  const { newScripts, ai, allowedProviders, hasKey, recordings } = useSettings();
  switch (id) {
    case "rehearsal": return <>{fadeStyles.find(style => style.value === newScripts.fade.style)?.label}</>;
    case "new-scripts": return <>{languages.find(language => language.value === newScripts.language)?.label}, {newScripts.strictness === "verbatim" ? "word for word" : "the meaning"}</>;
    case "recordings": return <>{recordings.keepAudio ? "Kept" : "Not kept"}</>;
    case "ai": {
      const ready = ai.providers.filter(provider => allowedProviders.includes(provider) && (hasKey[provider] || provider === "openRouter" && !!builtInOpenRouterKey()));
      const first = ready[0];
      return <>{!first ? "Off" : first === "openRouter" && !hasKey.openRouter ? "Free AI on" : `${providers[first].name} on`}</>;
    }
  }
}
function AccountValue() {
  const { email } = useAccount();
  return <>{email ?? (googleClientID ? "Not signed in" : "On this device")}</>;
}

/** How a section is set, in a few words, for the phone's list of sections. */
export function SectionValue({ id }: { id: SectionID }) {
  return <span className="settings-nav-value">
    {id === "appearance" ? <AppearanceValue/> : id === "account" ? <AccountValue/> : <SettingsValue id={id}/>}
  </span>;
}
