import { Fragment, useId, useRef, useState } from "react";
import { Button } from "../components/Button.tsx";
import { Segmented } from "../components/Segmented.tsx";
import { TextField } from "../components/TextField.tsx";
import { useToast } from "../components/Toast.tsx";
import { useSettings, useSettingsActions, type JudgeDifficulty } from "../data/settings.ts";
import { aiMode, keyProblem, providerForKey, providers, toughness, type AIMode } from "./ai.ts";
import { freeAIProviders } from "../backend/builtInAI.ts";
import { ProviderID } from "../../../src/CoachAgent/index.ts";

const errorText = (error: unknown) => error instanceof Error ? error.message : "Couldn't save that change.";

/** The device's one key: saving it switches the AI to the service it belongs to, and drops any other key. */
function KeyField({ saved, onRemoved }: { saved: ProviderID | undefined; onRemoved: () => void }) {
  const state = useSettings();
  const data = useSettingsActions();
  const toast = useToast();
  // The key lives only in the input element until it is saved; React never holds it.
  const input = useRef<HTMLInputElement>(null);
  const [filled, setFilled] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [busy, setBusy] = useState(false);
  // The key shows as saved only once it is stored: the settings snapshot has it a moment before.
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string>();
  const errorID = useId();
  const save = async () => {
    const value = input.current?.value.trim();
    if (!value) return;
    const wrong = keyProblem(value), id = providerForKey(value);
    setProblem(wrong);
    if (wrong || !id) { input.current?.focus(); return; }
    setBusy(true);
    setSaving(true);
    try {
      for (const other of ProviderID.allCases) if (other !== id && state.hasKey[other]) await data.setKey(other, undefined);
      // Allowed first: the saved key shows as soon as it is stored, and must not show while the AI is still off.
      data.setAllowedProviders([id]);
      await data.setKey(id, value);
      if (input.current) input.current.value = "";
      setFilled(false);
      setReplacing(false);
    } catch (error) { toast({ message: errorText(error) }); }
    finally { setBusy(false); setSaving(false); }
  };
  const remove = async () => {
    if (!saved) return;
    setBusy(true);
    try { await data.setKey(saved, undefined); data.setAllowedProviders([]); onRemoved(); toast({ message: "Removed your key from this device" }); }
    catch (error) { toast({ message: errorText(error) }); }
    finally { setBusy(false); }
  };
  if (saved && !replacing && !saving) return <div className="settings-key-saved">
    <span>{providers[saved].name} key on this device</span>
    <Button variant="quiet" size="small" onClick={() => setReplacing(true)} disabled={busy}>Replace</Button>
    <Button variant="quiet" size="small" onClick={remove} busy={busy}>Remove</Button>
  </div>;
  return <form className="settings-key" onSubmit={event => { event.preventDefault(); void save(); }}>
    <TextField ref={input} label="Your key" type="password" autoComplete="off" spellCheck={false} autoFocus
      placeholder="sk-ant-…" aria-invalid={!!problem} aria-describedby={problem ? errorID : undefined}
      onChange={event => { setFilled(!!event.currentTarget.value.trim()); setProblem(undefined); }}
      onKeyDown={event => { if (event.key === "Escape" && replacing) { event.preventDefault(); setReplacing(false); } }}/>
    <Button type="submit" size="small" disabled={!filled} busy={busy}>Save</Button>
    {problem && <p className="dgn-field-error settings-key-error" id={errorID} role="alert">{problem}</p>}
    {replacing
      ? <Button variant="quiet" size="small" onClick={() => setReplacing(false)}>Cancel</Button>
      : <a className="settings-key-link" href="https://console.anthropic.com/settings/keys" target="_blank" rel="noreferrer">Get a Claude key at console.anthropic.com</a>}
  </form>;
}

export function AISettings() {
  const state = useSettings();
  const data = useSettingsActions();
  const toast = useToast();
  const freeAI = freeAIProviders().length > 0;
  const saved = aiMode(state.allowedProviders, state.hasKey, freeAI);
  // "Your own key" picked before a key is saved shows the key field; the AI stays off until the key is saved.
  const [addingKey, setAddingKey] = useState(false);
  const mode: AIMode = addingKey && saved !== "own" ? "own" : saved;
  const ownKey = ProviderID.allCases.find(id => state.hasKey[id]);
  const attempt = async (action: () => void | Promise<void>) => {
    try { await action(); } catch (error) { toast({ message: errorText(error) }); }
  };
  const choose = (next: AIMode) => attempt(async () => {
    setAddingKey(next === "own" && !ownKey);
    if (next === "off") return data.setAllowedProviders([]);
    if (next === "own") return data.setAllowedProviders(ownKey ? [ownKey] : []);
    // The free AI is Claude, and a saved Claude key would answer in its place, so choosing it drops the device's key.
    if (ownKey) { await data.setKey(ownKey, undefined); toast({ message: "Removed your key from this device" }); }
    data.setAllowedProviders(freeAIProviders());
  });
  const name = useId();
  const choices: { value: AIMode; label: string; description: string }[] = [
    ...freeAI ? [{ value: "free" as const, label: "Free AI", description: "Claude, from the app. No key needed, with a daily limit. Your script and messages go to Anthropic to answer." }] : [],
    { value: "own", label: "Your own key", description: ownKey
      ? `${providers[ownKey].name}, with your key. The key stays on this device; your script and messages go only to ${providers[ownKey].name}.`
      : "A Claude or Gemini key. It stays on this device; your script and messages go only to that service." },
    { value: "off", label: "Off", description: "The coach and the judge are off, and nothing is sent anywhere." },
  ];
  if (state.deviceRemoved) return <p className="settings-note">This device's data was removed. Open a fresh library to set up AI again.</p>;
  return <>
    <section aria-labelledby="settings-ai-heading">
      <h2 id="settings-ai-heading">Coach and judge</h2>
      <fieldset className="settings-choices" data-setting="mode">
        <legend>Who answers</legend>
        {choices.map(choice => <Fragment key={choice.value}>
          <label className="settings-choice">
            <input type="radio" name={name} value={choice.value} checked={mode === choice.value} onChange={() => void choose(choice.value)}/>
            <span><strong>{choice.label}</strong><span>{choice.description}</span></span>
          </label>
          {choice.value === "own" && mode === "own" && <div className="settings-own-key"><KeyField saved={ownKey} onRemoved={() => setAddingKey(true)}/></div>}
        </Fragment>)}
      </fieldset>
    </section>
    <section aria-labelledby="settings-judge-heading" data-setting="toughness">
      <h2 id="settings-judge-heading">Judge</h2>
      <Segmented label="Toughness" value={state.ai.judgeDifficulty}
        options={(Object.keys(toughness) as JudgeDifficulty[]).map(value => ({ value, label: toughness[value].label }))}
        onChange={value => { if (value in toughness) void attempt(() => data.setJudgeDifficulty(value as JudgeDifficulty)); }}/>
      <p className="settings-note">{toughness[state.ai.judgeDifficulty].description}</p>
    </section>
  </>;
}
