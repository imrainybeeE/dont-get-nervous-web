import { useEffect, useRef, useState } from "react";
import { Button } from "../components/Button.tsx";
import { Segmented } from "../components/Segmented.tsx";
import { Slider } from "../components/Slider.tsx";
import { Toggle } from "../components/Toggle.tsx";
import { fixBeside } from "../data/messages.ts";
import { scriptOptionMessage, useScriptOptions, type ScriptOptionKey, type ScriptOptionResult, type ScriptOptions, type ScriptOptionValues } from "../data/scriptOptions.ts";
import type { ScriptLanguage, Strictness } from "../data/settings.ts";
import { accents, fadeStyles, languages } from "../settings/scriptDefaults.ts";
import { FadePreview, sampleLines } from "../settings/FadePreview.tsx";
import { Sheet } from "./Sheet.tsx";

/** A slider that moves freely and saves once the student stops dragging. */
function useSettled<T>(value: T, save: (value: T) => void): [T, (value: T) => void] {
  const [local, setLocal] = useState(value);
  const [synced, setSynced] = useState(value);
  if (JSON.stringify(synced) !== JSON.stringify(value)) { setSynced(value); setLocal(value); }
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const unsaved = useRef<T>(undefined);
  const latest = useRef(save);
  latest.current = save;
  const flush = () => {
    clearTimeout(timer.current);
    if (unsaved.current !== undefined) latest.current(unsaved.current);
    unsaved.current = undefined;
  };
  // Closing the sheet (or switching tabs) mid-drag still saves where the slider ended up.
  useEffect(() => flush, []);
  return [local, next => {
    setLocal(next);
    unsaved.current = next;
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, 300);
  }];
}

const minutes = (seconds: number) => {
  if (seconds <= 0) return "No target";
  const m = Math.floor(seconds / 60), s = seconds % 60;
  return s ? `${m} min ${s} s` : `${m} min`;
};
const rounds = (n: number) => n === 1 ? "1 clean run" : `${n} clean runs`;
const fadeRunsMax = 6;

function Reset({ options, keys, onReset }: { options: ScriptOptions; keys: ScriptOptionKey[]; onReset(): void }) {
  if (keys.every(key => options[key].matchesDefault)) return null;
  return <div className="sheet-actions"><Button variant="quiet" size="small" onClick={onReset}>Use my defaults</Button></div>;
}

/** The options with a change the student just made, shown while it is being saved. */
function withChange(options: ScriptOptions | undefined, change: Partial<ScriptOptionValues>): ScriptOptions | undefined {
  if (!options) return options;
  const next = { ...options } as Record<ScriptOptionKey, ScriptOptions[ScriptOptionKey]>;
  for (const key of Object.keys(change) as ScriptOptionKey[]) next[key] = { ...options[key], value: change[key] as never };
  return next as ScriptOptions;
}

/** How this tab is practised: follow, target time, fading, hints, language and accent. */
export function ScriptOptionsSheet({ scriptID, open, onClose, sample }: {
  scriptID: string; open: boolean; onClose(): void;
  /** A line of this tab's speech, for the fading preview. */
  sample?: string | undefined;
}) {
  const { controller, state } = useScriptOptions(scriptID);
  const [problem, setProblem] = useState<string>();
  const run = (work: Promise<ScriptOptionResult<ScriptOptions>>) => work.then(result => {
    setProblem(result.ok ? undefined : scriptOptionMessage(result.error).text);
  });
  // Choices show at once; the saved options replace them when every write in flight lands (or the error explains why not).
  const [shown, setShown] = useState<Partial<ScriptOptionValues>[]>([]);
  const writing = useRef(0);
  const options = shown.reduce(withChange, state.options);
  const choose = (change: Partial<ScriptOptionValues>, work: () => Promise<ScriptOptionResult<ScriptOptions>>) => {
    writing.current++;
    setShown(changes => [...changes, change]);
    void run(work()).finally(() => { if (--writing.current === 0) setShown([]); });
  };
  const [target, setTarget] = useSettled(options?.targetDuration.value ?? 0, seconds => run(controller.set("targetDuration", seconds > 0 ? seconds : undefined)));
  // Saved together, so a word never disappears before it shrinks (as in Settings → Rehearsal).
  const [runs, setRuns] = useSettled({ toInitial: options?.fade.value.cleanRoundsToInitial ?? 1, toHidden: options?.fade.value.cleanRoundsToHidden ?? 2 },
    next => run(controller.setFade({ cleanRoundsToInitial: next.toInitial, cleanRoundsToHidden: next.toHidden })));
  const [hintDelay, setHintDelay] = useSettled(options?.hints.value.initialDelay ?? 3, s => run(controller.setHints({ initialDelay: s })));

  return <Sheet title="Script options" open={open} onClose={onClose}>
    {!options ? state.message
        ? <div className="sheet-error" role="alert"><p>{state.message.text}</p>{fixBeside(state.message, "Try again") && <p>{state.message.fix}</p>}<Button onClick={() => void controller.refresh()}>Try again</Button></div>
        : <p role="status">Loading…</p>
      : <>
        {problem && <div className="sheet-error" role="alert"><p>{problem}</p></div>}
        <section className="sheet-fields" aria-label="Follow and timing">
          <div>
            <Segmented label="Follow" value={options.strictness.value}
              options={[{ value: "verbatim", label: "Word for word" }, { value: "meaning", label: "The meaning" }]}
              onChange={value => choose({ strictness: value as Strictness }, () => controller.set("strictness", value as Strictness))} />
            <p className="sheet-small">Word for word counts every word. The meaning lets close paraphrases count.</p>
          </div>
          <Slider label="Target time" min={0} max={1200} step={15} value={target} formatValue={minutes} onChange={setTarget} />
          <Reset options={options} keys={["strictness", "targetDuration"]}
            onReset={() => choose({ strictness: options.strictness.defaultValue, targetDuration: options.targetDuration.defaultValue },
              async () => { await controller.reset("strictness"); return controller.reset("targetDuration"); })} />
        </section>
        <section className="sheet-fields" aria-labelledby="options-fade">
          <h2 id="options-fade">Fading</h2>
          <Segmented label="How words fade" value={options.fade.value.style}
            options={fadeStyles.map(({ value, label }) => ({ value, label }))}
            onChange={value => {
              const style = value as typeof options.fade.value.style;
              choose({ fade: { ...options.fade.value, style } }, () => controller.setFade({ style }));
            }} />
          <p className="sheet-small">{fadeStyles.find(style => style.value === options.fade.value.style)?.description}</p>
          {/* One scale for both, so the same number of runs sits at the same place on each; a word can't be gone from the
              start, so the second starts at 1, drawn from where 1 is on the first. */}
          {options.fade.value.style !== "wordsVanish" &&
            <Slider label="Clean runs before a word shrinks" min={0} max={fadeRunsMax} value={runs.toInitial} formatValue={rounds}
              onChange={value => setRuns({ toInitial: value, toHidden: Math.max(value, 1, runs.toHidden) })} />}
          <Slider label="Clean runs before a word disappears" className="fade-gone" min={1} max={fadeRunsMax} value={runs.toHidden} formatValue={rounds}
            onChange={toHidden => setRuns({ toHidden, toInitial: Math.min(toHidden, runs.toInitial) })} />
          <FadePreview text={sample ?? sampleLines[options.language.value]} language={options.language.value}
            fade={{ ...options.fade.value, cleanRoundsToInitial: runs.toInitial, cleanRoundsToHidden: runs.toHidden }} />
          <Reset options={options} keys={["fade"]} onReset={() => choose({ fade: options.fade.defaultValue }, () => controller.reset("fade"))} />
        </section>
        <section className="sheet-fields" aria-labelledby="options-hints">
          <h2 id="options-hints">Hints</h2>
          <Toggle label="Show a hint when you're stuck" checked={options.hints.value.enabled} onChange={enabled => choose({ hints: { ...options.hints.value, enabled } }, () => controller.setHints({ enabled }))} />
          {options.hints.value.enabled &&
            <Slider label="Wait before a hint" min={1} max={10} step={0.5} value={hintDelay} formatValue={s => `${s} s`} onChange={setHintDelay} />}
          <Reset options={options} keys={["hints"]} onReset={() => choose({ hints: options.hints.defaultValue }, () => controller.reset("hints"))} />
        </section>
        <section className="sheet-fields" aria-labelledby="options-language">
          <h2 id="options-language">Language</h2>
          <Segmented label="Language" value={options.language.value} options={languages}
            onChange={value => choose({ language: value as ScriptLanguage }, () => controller.set("language", value as ScriptLanguage).then(async result =>
              result.ok ? controller.reset("accent") : result))} />
          {options.language.value !== "ms" && (() => {
            const accent = accents[options.language.value];
            return <div>
              <Segmented label={accent.label} value={options.accent.value} options={accent.options}
                onChange={locale => choose({ accent: locale }, () => controller.set("accent", locale))} />
              {accent.note && <p className="sheet-small">{accent.note}</p>}
            </div>;
          })()}
        </section>
      </>}
  </Sheet>;
}
