import { Segmented } from "../components/Segmented.tsx";
import { useToast } from "../components/Toast.tsx";
import { useSettings, useSettingsActions, type ScriptLanguage, type Strictness } from "../data/settings.ts";
import { accents, accentValue, languages } from "./scriptDefaults.ts";

export function NewScripts() {
  const state = useSettings();
  const data = useSettingsActions();
  const toast = useToast();
  const attempt = (work: Promise<void>) => void work.catch((error: unknown) =>
    toast({ message: error instanceof Error ? error.message : "Couldn't save that change." }));
  const { newScripts } = state;
  return <>
    <p className="settings-lede">For new speeches and new tabs. Each tab can change these in its own options.</p>
    <section aria-labelledby="settings-language-heading" data-setting="language">
      <h2 id="settings-language-heading">Language</h2>
      <Segmented label="Language" className="settings-hidden-legend" value={newScripts.language} options={languages}
        onChange={value => attempt(data.setLanguage(value as ScriptLanguage))}/>
    </section>
    <section aria-labelledby="settings-accent-heading">
      <h2 id="settings-accent-heading">Accent</h2>
      <div className="settings-stack">
        {(Object.keys(accents) as (keyof typeof accents)[]).map(language => {
          const { label, options, note } = accents[language];
          return <div key={language} data-setting={label.toLowerCase().replace(/\s+/g, "-")}>
            <Segmented label={label} value={accentValue(newScripts.accents, language)} options={options}
              onChange={locale => attempt(data.setAccent(language, locale))}/>
            {note && <p className="settings-note">{note}</p>}
          </div>;
        })}
      </div>
    </section>
    <section aria-labelledby="settings-follow-heading" data-setting="follow">
      <h2 id="settings-follow-heading">Follow</h2>
      <Segmented label="Follow" className="settings-hidden-legend" value={newScripts.strictness}
        options={[{ value: "verbatim", label: "Word for word" }, { value: "meaning", label: "The meaning" }]}
        onChange={value => attempt(data.setStrictness(value as Strictness))}/>
      <p className="settings-note">Word for word counts every word. The meaning lets close paraphrases count.</p>
    </section>
  </>;
}
