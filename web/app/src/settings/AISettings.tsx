import { useId, useRef, useState } from "react";
import { Button } from "../components/Button.tsx";
import { Segmented } from "../components/Segmented.tsx";
import { TextField } from "../components/TextField.tsx";
import { Toggle } from "../components/Toggle.tsx";
import { useToast } from "../components/Toast.tsx";
import { useSettings, useSettingsActions, type JudgeDifficulty, type ProviderID } from "../data/settings.ts";
import { UpIcon } from "../icons/Icons.tsx";
import { keyProblem, modelChoice, modelChoices, modelFallbackText, providerOrder, providerStatus, providers, toughness } from "./ai.ts";
import { builtInOpenRouterKey } from "../backend/builtInAI.ts";
import { OpenRouterProvider } from "../../../src/CoachAgent/index.ts";

const errorText = (error: unknown) => error instanceof Error ? error.message : "Couldn't save that change.";

function KeyField({ id, saved, optional, onSaved }: { id: ProviderID; saved: boolean; optional: boolean; onSaved: () => void }) {
  const data = useSettingsActions();
  const toast = useToast();
  // The key lives only in the input element until it is saved; React never holds it.
  const input = useRef<HTMLInputElement>(null);
  const [filled, setFilled] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const errorID = useId();
  const { name, keyURL, keyHost, placeholder, free } = providers[id];
  const save = async () => {
    const value = input.current?.value.trim();
    if (!value) return;
    const wrong = keyProblem(id, value);
    setProblem(wrong);
    if (wrong) { input.current?.focus(); return; }
    setBusy(true);
    try {
      await data.setKey(id, value);
      if (input.current) input.current.value = "";
      setFilled(false);
      setReplacing(false);
      onSaved();
    } catch (error) { toast({ message: errorText(error) }); }
    finally { setBusy(false); }
  };
  const remove = async () => {
    setBusy(true);
    try { await data.setKey(id, undefined); toast({ message: `Removed the ${name} key` }); }
    catch (error) { toast({ message: errorText(error) }); }
    finally { setBusy(false); }
  };
  if (saved && !replacing) return <div className="settings-key-saved">
    <span>Key on this device</span>
    <Button variant="quiet" size="small" onClick={() => setReplacing(true)} disabled={busy}>Replace</Button>
    <Button variant="quiet" size="small" onClick={remove} busy={busy}>Remove</Button>
  </div>;
  return <form className="settings-key" onSubmit={event => { event.preventDefault(); void save(); }}>
    <TextField ref={input} label={optional ? `Your own ${name} key (optional)` : `${name} key`} type="password" autoComplete="off" spellCheck={false} autoFocus={replacing}
      placeholder={placeholder} aria-invalid={!!problem} aria-describedby={problem ? errorID : undefined}
      onChange={event => { setFilled(!!event.currentTarget.value.trim()); setProblem(undefined); }}
      onKeyDown={event => { if (event.key === "Escape" && replacing) { event.preventDefault(); setReplacing(false); } }}/>
    <Button type="submit" size="small" disabled={!filled} busy={busy}>Save</Button>
    {problem && <p className="dgn-field-error settings-key-error" id={errorID} role="alert">{problem}</p>}
    {replacing
      ? <Button variant="quiet" size="small" onClick={() => setReplacing(false)}>Cancel</Button>
      : <a className="settings-key-link" href={keyURL} target="_blank" rel="noreferrer">Get a {free ? "free " : ""}key at {keyHost}</a>}
  </form>;
}

function ModelField({ model }: { model: string }) {
  const data = useSettingsActions();
  const [other, setOther] = useState(modelChoice(model) === "other");
  const [draft, setDraft] = useState(other ? model : "");
  const [error, setError] = useState<string>();
  const field = useRef<HTMLInputElement>(null);
  const save = async (value: string) => {
    try { await data.setOpenRouterModel(value); setError(undefined); }
    catch { setError(`Use a model ID like ${OpenRouterProvider.recommended}.`); }
  };
  const commit = () => {
    const value = draft.trim();
    if (!value || value === model) { setError(undefined); return; }
    void save(value);
  };
  return <div className="settings-model" data-setting="model">
    <Segmented label="Model" value={other ? "other" : modelChoice(model)} options={modelChoices} onChange={value => {
      if (value !== "other") { setOther(false); setDraft(""); setError(undefined); void save(value); return; }
      setOther(true);
      requestAnimationFrame(() => field.current?.focus());
    }}/>
    {other && <TextField ref={field} label="Model ID" value={draft} error={error} initiallyTouched spellCheck={false} autoComplete="off"
      placeholder={OpenRouterProvider.recommended}
      onChange={event => setDraft(event.currentTarget.value)} onBlur={commit}
      onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); commit(); } }}/>}
    <p className="settings-note">{modelFallbackText(other ? draft.trim() : model)}</p>
  </div>;
}

export function AISettings() {
  const state = useSettings();
  const data = useSettingsActions();
  const toast = useToast();
  const order = providerOrder(state.ai.providers);
  const builtIn = (id: ProviderID) => id === "openRouter" && !!builtInOpenRouterKey();
  // A service switched on without the key it needs opens its details, so the key field is right there.
  const needsKey = (id: ProviderID) => state.allowedProviders.includes(id) && !state.hasKey[id] && !builtIn(id);
  const [opened, setOpened] = useState<ReadonlySet<ProviderID>>(() => new Set(order.filter(needsKey)));
  const list = useRef<HTMLOListElement>(null);
  const show = (id: ProviderID, open: boolean) => setOpened(old => {
    if (old.has(id) === open) return old;
    const next = new Set(old);
    if (open) next.add(id); else next.delete(id);
    return next;
  });
  const attempt = async (action: () => void | Promise<void>) => {
    try { await action(); } catch (error) { toast({ message: errorText(error) }); }
  };
  const move = (index: number, by: -1 | 1) => {
    const next = [...order], id = order[index]!;
    [next[index], next[index + by]] = [next[index + by]!, next[index]!];
    void attempt(async () => {
      await data.setProviderOrder(next);
      // At the top or bottom the pressed button turns off under the finger: its partner in the same row takes focus.
      requestAnimationFrame(() => {
        const active = document.activeElement;
        if (active && active !== document.body && !(active as HTMLButtonElement).disabled) return;
        list.current?.querySelector<HTMLElement>(`[data-setting="${id.toLowerCase()}"] .settings-ai-order button:not(:disabled)`)?.focus({ preventScroll: true });
      });
    });
  };
  const allow = (id: ProviderID, on: boolean) => attempt(async () => {
    await data.setAllowedProviders(on ? [...state.allowedProviders, id] : state.allowedProviders.filter(other => other !== id));
    if (on && !state.hasKey[id] && !builtIn(id)) {
      show(id, true);
      requestAnimationFrame(() => list.current?.querySelector<HTMLInputElement>(`[data-setting="${id.toLowerCase()}"] .settings-key input`)?.focus());
    }
  });
  if (state.deviceRemoved) return <p className="settings-note">This device's data was removed. Open a fresh library to set up AI again.</p>;
  return <>
    <section aria-labelledby="settings-ai-heading">
      <h2 id="settings-ai-heading">AI services</h2>
      <p className="settings-lede">The coach and the judge try these in order. Your script and messages go to the service that answers. Keys stay on this device.</p>
      <ol className="settings-ai-list" ref={list}>
        {order.map((id, index) => {
          const allowed = state.allowedProviders.includes(id), name = providers[id].name;
          return <li key={id} className="settings-ai-card" data-allowed={allowed} data-setting={id.toLowerCase()}>
            <div className="settings-ai-head">
              <span className="settings-ai-rank" aria-hidden="true">{index + 1}</span>
              <Toggle label={name} checked={allowed} onChange={on => void allow(id, on)}/>
            </div>
            <p className="settings-ai-status" data-ready={allowed && (state.hasKey[id] || builtIn(id))}>{providerStatus(allowed, state.hasKey[id], builtIn(id))}</p>
            <details className="settings-disclosure settings-ai-more" open={opened.has(id)} onToggle={event => show(id, event.currentTarget.open)}>
              <summary>{id === "openRouter" ? builtIn(id) ? "Model, your own key and order" : "Key, model and order" : "Key and order"}</summary>
              <div className="settings-ai-details">
                <KeyField id={id} saved={state.hasKey[id]} optional={builtIn(id)} onSaved={() => { if (!allowed) void allow(id, true); }}/>
                {id === "openRouter" && <ModelField key={state.ai.openRouterModel} model={state.ai.openRouterModel}/>}
                <div className="settings-ai-order" role="group" aria-label={`Order of ${name}`}>
                  <Button variant="quiet" size="small" disabled={index === 0} onClick={() => move(index, -1)}><UpIcon/>Try sooner</Button>
                  <Button variant="quiet" size="small" disabled={index === order.length - 1} onClick={() => move(index, 1)}><span className="settings-down"><UpIcon/></span>Try later</Button>
                </div>
              </div>
            </details>
          </li>;
        })}
      </ol>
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
