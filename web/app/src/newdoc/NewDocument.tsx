import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { LanguageDetector } from "../../../src/ScriptImport/index.ts";
import { Button } from "../components/Button.tsx";
import { Dialog } from "../components/Dialog.tsx";
import { ModalSheet } from "../components/ModalSheet.tsx";
import { Segmented } from "../components/Segmented.tsx";
import { TextArea } from "../components/TextArea.tsx";
import { TextField } from "../components/TextField.tsx";
import { Tile } from "../components/Tile.tsx";
import { documentSamples } from "../data/documents.ts";
import { useImport, type ScriptLanguage, type Strictness } from "../data/importing.ts";
import { settingsHash } from "../data/messages.ts";
import { DictateIcon, OpenFileIcon, PasteTypeIcon, PhotoIcon, WarningIcon } from "../icons/Icons.tsx";
import { fileAccept, hasUnsavedWork, languageName, languageOptions, screenFor, scriptCount, workingText, type Step } from "./logic.ts";
import "./newdoc.css";

type Pending = { proceed: () => void } | undefined;

export function NewDocument({ open, onClose, onSaved, onSample, addingSample }: {
  open: boolean; onClose(): void; onSaved?(route: string): void;
  /** Makes and opens a public sample, as first run's samples do. */
  onSample?(language: ScriptLanguage): void; addingSample?: ScriptLanguage;
}): React.JSX.Element | null {
  const { controller, state } = useImport();
  const [step, setStep] = useState<Step>("choose");
  const [typed, setTyped] = useState("");
  const [dictating, setDictating] = useState(false);
  const [dictateLanguage, setDictateLanguage] = useState<ScriptLanguage>("en");
  const [changingLanguage, setChangingLanguage] = useState(false);
  const [pending, setPending] = useState<Pending>();
  // A way to Settings waits until the sheet has gone: Settings can't be used under a modal sheet.
  const afterClose = useRef<string>(undefined);
  const file = useRef<HTMLInputElement>(null);
  const photos = useRef<HTMLInputElement>(null);
  const title = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const screen = screenFor(state, step);
  const unsaved = hasUnsavedWork(state, step, typed);

  const clear = () => { setStep("choose"); setTyped(""); setDictating(false); setChangingLanguage(false); };
  const reset = async () => { await controller.cancel(); clear(); };
  const guard = (proceed: () => void) => unsaved ? setPending({ proceed }) : proceed();
  const requestClose = () => guard(() => { void controller.cancel(); onClose(); });
  const back = () => guard(() => void reset());
  const openSpeech = (route: string) => { if (onSaved) onSaved(route); else window.location.hash = route; };
  const save = async () => { const route = await controller.save(); if (route) openSpeech(route); };
  const skip = async () => { const route = await controller.blank(); if (route) openSpeech(route); };
  // A new step starts at its top, and the check at its heading: no field or tile looks chosen before the student acts.
  useEffect(() => {
    heading.current?.closest(".modal-sheet-scroll")?.scrollTo({ top: 0 });
    if (screen === "review") heading.current?.focus({ preventScroll: true });
  }, [screen]);

  const draft = state.draft;
  const message = state.message;
  const reviewing = screen === "review" && !!draft;
  const typedLanguage = LanguageDetector.detect(typed);
  const messageBlock = message && screen !== "working" && <div className="newdoc-message" role="alert">
    <p>{message.text}</p>
    {message.fix && <p className="newdoc-note">{message.fix}</p>}
    {message.action === "openSettings.speech" && <Button variant="quiet" size="small" onClick={() => guard(() => {
      afterClose.current = settingsHash("openSettings.speech"); void controller.cancel(); onClose();
    })}>Speech settings</Button>}
    {message.action === "editTitle" && <Button variant="quiet" size="small" onClick={() => title.current?.focus()}>Edit the title</Button>}
  </div>;
  // A step's own actions stay in view under its scrolling page: the Write step's under a long paste, the draft check's
  // with any problem saving it.
  const footer = screen === "write" ? <div className="newdoc-footer newdoc-footer-write">
    {messageBlock}
    <p className="newdoc-meta" aria-live="polite">{typed.trim() && <>
      {scriptCount(typed, typedLanguage)}
      {typedLanguage && <> · <span className="newdoc-language-word">{languageName(typedLanguage)}</span></>}
    </>}</p>
    <div className="newdoc-actions">
      <Button type="submit" form="newdoc-write" variant="primary" disabled={!typed.trim()} busy={state.status === "importing"}>Continue</Button>
      {!typed.trim() && <Button variant="quiet" onClick={() => void skip()}>Start blank</Button>}
    </div>
  </div> : reviewing ? <div className="newdoc-footer">
    {messageBlock}
    <div className="newdoc-actions">
      <Button variant="primary" busy={state.status === "saving"} onClick={() => void save()}>Save and open</Button>
      <Button variant="quiet" onClick={back}>Start over</Button>
    </div>
  </div> : undefined;
  // The online-speech question, or a problem, shown where it came from: under the tiles on the first step.
  const notice = controller.needsSpeechConsent && screen !== "working" ? <div className="newdoc-message newdoc-question" role="alert">
    <p>This browser can only recognise speech online, which may send your voice to Apple or Google. Allow it?</p>
    <div className="newdoc-consent">
      <Button variant="primary" size="small" onClick={() => void controller.answerSpeechConsent("allowed", dictateLanguage)}>Allow</Button>
      <Button variant="quiet" size="small" onClick={() => void controller.answerSpeechConsent("onDeviceOnly", dictateLanguage)}>Don't allow</Button>
    </div>
  </div> : !reviewing && messageBlock;
  return <ModalSheet open={open} labelledBy="newdoc-heading" onRequestClose={requestClose} footer={footer} className="newdoc-sheet"
    onBack={screen !== "choose" && screen !== "working" ? back : undefined}
    onClosed={() => {
      clear();
      const next = afterClose.current;
      afterClose.current = undefined;
      if (next) window.location.hash = next;
    }}>
        <div className="newdoc-content" key={screen}>
          <h2 id="newdoc-heading" ref={heading} tabIndex={-1} data-autofocus="" className={screen === "choose" || screen === "write" || reviewing ? undefined : "newdoc-hidden"}>
            {reviewing ? "Check your speech" : "New speech"}</h2>
          {screen === "choose" && <>
            <div className="newdoc-tiles">
              <Tile className="glass glass--tint newdoc-lead" label="Write or paste" icon={<PasteTypeIcon/>} onClick={() => setStep("write")}/>
              <Tile className="glass" label="Open a file" icon={<OpenFileIcon/>} onClick={() => file.current?.click()}/>
              <Tile className="glass" label="Photos of a paper script" icon={<PhotoIcon/>} onClick={() => photos.current?.click()}/>
              <Tile className="glass" label="Dictate" icon={<DictateIcon/>} aria-expanded={dictating} onClick={() => setDictating(!dictating)}/>
            </div>
            {dictating && <div className="newdoc-dictate">
              <Segmented label="Language you'll speak" value={dictateLanguage} options={languageOptions}
                onChange={value => setDictateLanguage(value as ScriptLanguage)}/>
              <Button variant="primary" onClick={() => void controller.fromSpeechSource(dictateLanguage)}>Start dictating</Button>
            </div>}
            {notice}
            <input ref={file} type="file" accept={fileAccept} hidden onChange={event => {
              const chosen = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (chosen) void controller.fromFile(chosen);
            }}/>
            <input ref={photos} type="file" accept="image/*" multiple hidden onChange={event => {
              const chosen = [...event.currentTarget.files ?? []];
              event.currentTarget.value = "";
              if (chosen.length) void controller.fromImages(chosen);
            }}/>
            {onSample && <div className="newdoc-samples" role="group" aria-labelledby="newdoc-samples-label">
              <span id="newdoc-samples-label">Try a sample</span>
              <div>{documentSamples.map(({ language }) => <Button key={language} variant="secondary" size="small"
                busy={addingSample === language} disabled={!!addingSample && addingSample !== language}
                aria-label={`${languageName(language)} sample`} onClick={() => onSample(language)}>{languageName(language)}</Button>)}</div>
            </div>}
          </>}
          {screen === "write" && <form id="newdoc-write" className="newdoc-write" onSubmit={event => { event.preventDefault(); if (typed.trim()) void controller.fromText(typed); }}>
            <TextArea className="newdoc-page" label="Your script" placeholder="Type or paste your speech" rows={10} autoFocus value={typed}
              onChange={event => setTyped(event.currentTarget.value)}/>
          </form>}
          {screen === "working" && <div className="newdoc-working" role="status">
            <p className={state.status === "dictating" ? "newdoc-listening" : undefined}>{workingText(state)}</p>
            {state.status === "dictating" && state.heard && <p className="newdoc-heard" aria-hidden="true">{state.heard}</p>}
            <div className="newdoc-actions newdoc-center">
              {state.status === "dictating" && <Button variant="primary" onClick={() => void controller.finishDictation()}>Finish</Button>}
              {state.status !== "cancelling" && <Button variant="quiet" onClick={() => void reset()}>Cancel</Button>}
            </div>
          </div>}
          {screen === "review" && draft && <div className="newdoc-review">
            {draft.warnings.length > 0 && <ul className="newdoc-warnings">
              {draft.warnings.map(warning => <li key={warning}><WarningIcon/><span>{warning}</span></li>)}
            </ul>}
            <TextField ref={title} label="Title" value={draft.title} onChange={event => controller.edit({ title: event.currentTarget.value })}/>
            {changingLanguage ? <div className="newdoc-language-choice">
              <Segmented label="Language" value={draft.language} options={languageOptions}
                onChange={value => controller.edit({ language: value as ScriptLanguage })}/>
              {draft.detectedLanguage && draft.detectedLanguage !== draft.language &&
                <p className="newdoc-note">It looks like {languageName(draft.detectedLanguage)}.</p>}
            </div> : <div className="newdoc-language">
              <span className="newdoc-label">Language</span>
              <p><span className="newdoc-language-word">{languageName(draft.language)}</span>
                {draft.detectedLanguage === draft.language && <span className="newdoc-note">, detected from your script</span>}</p>
              <Button variant="quiet" size="small" aria-label="Change language" onClick={() => {
                // The button goes with the swap; the language now chosen takes focus instead of the page.
                flushSync(() => setChangingLanguage(true));
                document.querySelector<HTMLElement>(".newdoc-language-choice input:checked")?.focus();
              }}>Change</Button>
            </div>}
            <div>
              <Segmented label="Follow" value={draft.strictness}
                options={[{ value: "verbatim", label: "Word for word" }, { value: "meaning", label: "The meaning" }]}
                onChange={value => controller.edit({ strictness: value as Strictness })}/>
              <p className="newdoc-note">Word for word counts every word. The meaning lets close paraphrases count.</p>
            </div>
            <TextArea className="newdoc-page" label="Script" rows={12} value={draft.body} onChange={event => controller.edit({ body: event.currentTarget.value })}/>
          </div>}
          {screen !== "choose" && screen !== "write" && notice}
        </div>
    <Dialog open={!!pending} onClose={() => setPending(undefined)} title="Discard this speech?"
      actions={[{ label: "Discard", variant: "primary", onClick: () => { const next = pending; setPending(undefined); next?.proceed(); } }]}>
      <p data-destructive="">What you've written or imported so far will be lost.</p>
    </Dialog>
  </ModalSheet>;
}
