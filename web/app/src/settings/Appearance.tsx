import { useId, useRef, useState } from "react";
import { Segmented } from "../components/Segmented.tsx";
import { Toggle } from "../components/Toggle.tsx";
import { useAppearance, useAppearanceActions, type AppearancePreferences, type TextSize, type Theme } from "../data/appearance.ts";
import { InfoIcon } from "../icons/Icons.tsx";
import { SchemeCards } from "./SchemeCards.tsx";
import { ThemeGrid } from "./ThemeGrid.tsx";
import { ThemeEditor } from "./ThemeEditor.tsx";
import { modeThemes } from "./modeThemes.ts";
import { SettingSlider } from "./SettingSlider.tsx";

type EffectKey = "screenShake" | "particles" | "sounds";
function EffectToggle({ label, description, setting, name }: { label: string; description: string; setting: EffectKey; name: string }) {
  const state = useAppearance();
  const data = useAppearanceActions();
  const id = useId();
  return <div className="settings-effect" data-setting={name}>
    <Toggle label={label} checked={state[setting]} aria-describedby={id}
      onChange={checked => data.update({ [setting]: checked } satisfies Partial<AppearancePreferences>)}/>
    <p id={id}>{description}</p>
  </div>;
}
export function Appearance() {
  const state = useAppearance();
  const data = useAppearanceActions();
  const selected = modeThemes(state);
  const [editor, setEditor] = useState<{ source: Theme; edit: boolean } | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  return <>
    {state.persistenceError && <p className="settings-persistence" role="status"><InfoIcon/>Changes apply now but can't be saved on this device.</p>}
    <section data-setting="colour-scheme"><h2>Colour scheme</h2><SchemeCards themes={selected} value={state.scheme} onChange={scheme => data.update({ scheme })}/></section>
    <ThemeGrid onEdit={(theme, element) => { opener.current = element; setEditor({ source: theme ?? selected[state.resolvedScheme], edit: !!theme }); }}/>
    <section><h2>Script text</h2>
      <SettingSlider setting="text-size" label="Text size" min={1} max={5} step={1} value={state.textSize} onChange={size => data.update({ textSize: size as TextSize })}/>
      <p className="settings-script-sample">Good morning, judges.</p>
    </section>
    <section data-setting="motion"><h2>Motion</h2>
      <Segmented label="Motion" options={[{ value: "full", label: "Full" }, { value: "calm", label: "Calm" }]} value={state.motion}
        onChange={motion => { if (motion === "full" || motion === "calm") data.update({ motion }); }} className="settings-hidden-legend"/>
      <p className="settings-note">Calm keeps every change but drops the movement.</p>
      {state.calmMotion && state.motion === "full" && <p className="settings-note">Your device asks for reduced motion, so Calm is on.</p>}
    </section>
    <section><h2>Effects</h2>
      <EffectToggle setting="screenShake" name="screen-shake" label="Screen shake" description="The page shakes when you miss a word."/>
      <EffectToggle setting="particles" name="particles" label="Particles" description="Sparks in Blackout when a word lands."/>
      <EffectToggle setting="sounds" name="sounds" label="Sounds" description="Wear headphones: the microphone also hears your speakers."/>
    </section>
    {editor && <ThemeEditor source={editor.source} edit={editor.edit} opener={opener} onClose={() => setEditor(null)}/>}
  </>;
}
