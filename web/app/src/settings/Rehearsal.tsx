import { useId } from "react";
import { Segmented } from "../components/Segmented.tsx";
import { Toggle } from "../components/Toggle.tsx";
import { useToast } from "../components/Toast.tsx";
import { useAccount, useAccountActions, type SpeechConsent } from "../data/account.ts";
import { useAppearance, useAppearanceActions } from "../data/appearance.ts";
import { useSettings, useSettingsActions, type FadeSettings } from "../data/settings.ts";
import { fadeStyles } from "./scriptDefaults.ts";
import { SettingSlider } from "./SettingSlider.tsx";
import { FadePreview, sampleLines } from "./FadePreview.tsx";

const seconds = (value: number) => `${value} s`;
const runs = (value: number) => value === 1 ? "1 run" : `${value} runs`;

export function Rehearsal() {
  const { newScripts } = useSettings();
  const { fade, hints } = newScripts;
  const data = useSettingsActions();
  const appearance = useAppearance();
  const appearanceData = useAppearanceActions();
  const { speechConsent } = useAccount();
  const account = useAccountActions();
  const toast = useToast();
  const styleName = useId();
  const attempt = (work: Promise<void>) => void work.catch((error: unknown) =>
    toast({ message: error instanceof Error ? error.message : "Couldn't save that change." }));
  const setFade = (change: Partial<FadeSettings>) => attempt(data.setFade(change));
  return <>
    <p className="settings-lede">Defaults for new speeches and new tabs. Each tab can change these in its own options.</p>
    <section aria-labelledby="settings-fade-heading">
      <h2 id="settings-fade-heading">Fading words</h2>
      <fieldset className="settings-choices" data-setting="how-words-fade">
        <legend>How words fade</legend>
        {fadeStyles.map(style => <label key={style.value} className="settings-choice">
          <input type="radio" name={styleName} value={style.value} checked={fade.style === style.value}
            onChange={() => setFade({ style: style.value })}/>
          <span><strong>{style.label}</strong><span>{style.description}</span></span>
        </label>)}
      </fieldset>
      <div className="settings-stack">
        {/* One scale for both (as in a tab's Script options); a word can't be gone from the start, so the second starts
            at 1, drawn from where 1 is on the first. */}
        {fade.style !== "wordsVanish" && <SettingSlider setting="clean-runs-before-a-word-shrinks" label="Clean runs before a word shrinks" min={0} max={6} value={fade.cleanRoundsToInitial} formatValue={runs}
          onChange={value => setFade({ cleanRoundsToInitial: value, cleanRoundsToHidden: Math.max(value, 1, fade.cleanRoundsToHidden) })}/>}
        <SettingSlider setting="clean-runs-before-a-word-disappears" className="fade-gone" label="Clean runs before a word disappears" min={1} max={6} value={fade.cleanRoundsToHidden} formatValue={runs}
          onChange={hidden => setFade({ cleanRoundsToHidden: hidden, cleanRoundsToInitial: Math.min(hidden, fade.cleanRoundsToInitial) })}/>
        <FadePreview text={sampleLines[newScripts.language]} language={newScripts.language} fade={fade}/>
        <div data-setting="when-you-miss-a-word">
          <Segmented label="When you miss a word" value={fade.onMiss}
            options={[{ value: "showAgain", label: "It comes back" }, { value: "stepBack", label: "It steps back" }]}
            onChange={value => setFade({ onMiss: value as FadeSettings["onMiss"] })}/>
          <p className="settings-note">{fade.onMiss === "showAgain" ? "A missed word shows in full again." : "A missed word goes back one step: gone, then first letter, then shown."}</p>
        </div>
        <div className="settings-effect" data-setting="keep-sentence-starts">
          <Toggle label="Keep sentence starts" checked={fade.keepSentenceStarts} onChange={on => setFade({ keepSentenceStarts: on })}/>
          <p>The first word of each sentence stays until the rest of it has gone.</p>
        </div>
      </div>
    </section>
    <section aria-labelledby="settings-hints-heading">
      <h2 id="settings-hints-heading">Hints</h2>
      <div className="settings-stack">
        <div className="settings-effect" data-setting="hints-when-youre-stuck">
          <Toggle label="Hints when you're stuck" checked={hints.enabled} onChange={on => attempt(data.setHints({ enabled: on }))}/>
          <p>The next word appears bit by bit when you pause.</p>
        </div>
        {hints.enabled && <>
          <SettingSlider setting="first-letter-after" label="First letter after" min={1} max={10} step={0.5} value={hints.initialDelay} formatValue={seconds}
            onChange={value => attempt(data.setHints({ initialDelay: value }))}/>
          <SettingSlider setting="whole-word-after-a-further" label="Whole word after a further" min={1} max={10} step={0.5} value={hints.fullDelay} formatValue={seconds}
            onChange={value => attempt(data.setHints({ fullDelay: value }))}/>
        </>}
      </div>
    </section>
    <section aria-labelledby="settings-speech-heading" data-setting="speech">
      <h2 id="settings-speech-heading">Speech recognition</h2>
      {speechConsent === "notAsked" && <p className="settings-status">Not asked yet. Choose one now, or the app asks the first time it needs to.</p>}
      <Segmented label="Speech recognition" className="settings-hidden-legend" value={speechConsent === "notAsked" ? "" : speechConsent ?? ""}
        options={[{ value: "allowed", label: "Online" }, { value: "onDeviceOnly", label: "This device only" }]}
        onChange={value => attempt(account.setSpeechConsent(value as SpeechConsent))}/>
      <p className="settings-note">Online sends your voice to Apple or Google and works in more browsers. This device only keeps it here, where the browser can.</p>
    </section>
    <section aria-labelledby="settings-blackout-heading">
      <h2 id="settings-blackout-heading">Blackout</h2>
      <div className="settings-effect" data-setting="blackout-hints">
        <Toggle label="Hints" checked={appearance.blackoutHints} onChange={on => appearanceData.update({ blackoutHints: on })}/>
        <p>Show the first letter when you're stuck.</p>
      </div>
    </section>
  </>;
}
