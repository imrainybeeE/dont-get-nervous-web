import { useMemo, useState } from "react";
import { Button } from "../components/Button.tsx";
import { Segmented } from "../components/Segmented.tsx";
import { drillRanges, drillSize, resolveDrillRange, useDrillHistory, type DrillRange, type TroubleWord } from "../data/drill.ts";
import { CheckIcon } from "../icons/Icons.tsx";
import type { Script, ScriptDocument } from "../../../src/ScriptModel/index.ts";
import type { Range } from "../../../src/Support/Range.ts";
import { Sheet } from "./Sheet.tsx";

const passChoices = [{ value: "2", label: "2" }, { value: "3", label: "3" }, { value: "5", label: "5" }];
const slips = (n: number) => n === 1 ? "1 slip before" : `${n} slips before`;

/** Misses and hints from earlier takes, per part: the parts that keep going wrong are the ones worth drilling. */
function troubleIn(range: DrillRange, trouble: readonly TroubleWord[]): number {
  return trouble.reduce((sum, word) => word.index >= range.tokens.lowerBound && word.index < range.tokens.upperBound ? sum + word.missed + word.hinted : sum, 0);
}

/** Choose a section or sentence of the open tab and practise it until it runs clean several times in a row. */
/** A part as the script writes it: its words run to the last one, so the full stop after it is added back. */
function withPunctuation(document: ScriptDocument, range: DrillRange): string {
  const last = document.tokens[range.tokens.upperBound - 1];
  const after = last ? document.body.slice(last.utf16Range.upperBound).match(/^[^\s\p{L}\p{N}]*/u)?.[0] ?? "" : "";
  return range.text + after;
}

export function DrillSheet({ script, document, demo, open, onClose, onStart, pick }: {
  script: Script; document: ScriptDocument; demo: boolean; open: boolean; onClose(): void;
  /** Sentences the coach offered to drill (zero-based), chosen when the sheet opens. */
  pick?: Range;
  /** Resolves with a message for the student when the drill couldn't start. */
  onStart(range: DrillRange, cleanPasses: number): Promise<string | undefined>;
}) {
  const ranges = useMemo(() => drillRanges(document), [document]);
  const whole = useMemo(() => {
    const result = document.tokens.length ? resolveDrillRange(document, { kind: "custom", tokens: { lowerBound: 0, upperBound: document.tokens.length } }) : undefined;
    return result?.ok ? result.value : undefined;
  }, [document]);
  const sections = ranges.filter(range => range.selection.kind === "section" && document.sections[range.selection.index]?.title !== undefined);
  const sentences = ranges.filter(range => range.selection.kind === "sentence");
  // Listed first and chosen; when it is also a sentence or section row, that row shows it chosen too.
  const coachPart = useMemo(() => {
    const first = pick && document.sentences[pick.lowerBound], last = pick && document.sentences[pick.upperBound - 1];
    if (!first || !last) return undefined;
    const tokens = { lowerBound: first.tokenRange.lowerBound, upperBound: last.tokenRange.upperBound };
    const same = ranges.find(range => range.tokens.lowerBound === tokens.lowerBound && range.tokens.upperBound === tokens.upperBound
      && (range.selection.kind === "sentence" || document.sections[range.selection.kind === "section" ? range.selection.index : -1]?.title !== undefined));
    if (same) return same;
    const result = resolveDrillRange(document, { kind: "custom", tokens });
    return result.ok ? result.value : undefined;
  }, [pick, document, ranges]);
  const [picked, setPicked] = useState<DrillRange | undefined>(coachPart);
  const [passes, setPasses] = useState("3");
  const [problem, setProblem] = useState<string>();
  const [starting, setStarting] = useState(false);

  const start = async (chosen: DrillRange) => {
    if (starting) return;
    setStarting(true);
    const message = await onStart(chosen, Number(passes));
    setStarting(false);
    setProblem(message);
  };

  if (!whole || !sentences.length) return <Sheet title="Drill a part" open={open} onClose={onClose}>
    <section><h1>Nothing to drill yet</h1><p>Write a sentence in this tab first.</p></section>
  </Sheet>;
  return <DrillChoices script={script} whole={whole} demo={demo} open={open} onClose={onClose} sections={sections} sentences={sentences}
    document={document} coachPart={coachPart} picked={picked} onPick={range => { setPicked(range); setProblem(undefined); }} passes={passes} onPasses={setPasses}
    problem={problem} starting={starting} onStart={chosen => void start(chosen)} />;
}

function DrillChoices({ script, whole, demo, open, onClose, sections, sentences, document, coachPart, picked, onPick, passes, onPasses, problem, starting, onStart }: {
  script: Script; whole: DrillRange; demo: boolean; open: boolean; onClose(): void;
  sections: readonly DrillRange[]; sentences: readonly DrillRange[]; document: ScriptDocument; coachPart: DrillRange | undefined;
  picked: DrillRange | undefined; onPick(range: DrillRange): void; passes: string; onPasses(value: string): void;
  problem: string | undefined; starting: boolean; onStart(range: DrillRange): void;
}) {
  const { state } = useDrillHistory(script, whole, demo);
  const trouble = state.words;
  // Until the student picks, suggest the sentence that went wrong most often; with no history, the first one.
  const suggested = useMemo(() => sentences.reduce((best, range) => troubleIn(range, trouble) > troubleIn(best, trouble) ? range : best, sentences[0]!), [sentences, trouble]);
  const chosen = picked ?? suggested;
  const row = (range: DrillRange, label: string) => {
    const count = troubleIn(range, trouble);
    const key = range.selection.kind === "custom" ? `custom-${range.tokens.lowerBound}` : `${range.selection.kind}-${range.selection.index}`;
    return <li key={key}><button type="button" className="sheet-row" aria-pressed={chosen === range} onClick={() => onPick(range)}>
      <span className="sheet-row-lead"><span className="sheet-row-mark"><CheckIcon /></span><span className="sheet-row-text">{label}</span></span>
      <span className={count ? "sheet-trouble" : undefined}>{count ? slips(count) : drillSize(document, range.tokens)}</span>
    </button></li>;
  };
  const footer = <>
    {problem && <p className="sheet-footer-problem" role="alert">{problem}</p>}
    <Segmented label="Clean runs in a row" value={passes} options={passChoices} onChange={onPasses} className="sheet-passes" />
    <Button className="glass--tint sheet-primary" busy={starting} onClick={() => onStart(chosen)}>Drill this part</Button>
  </>;
  return <Sheet title="Drill a part" open={open} onClose={onClose} footer={footer}>
    <section>
      <p>Say one part again and again until you get it right several times in a row. A run with no missed {document.language === "zh" ? "characters" : "words"} counts as clean.</p>
    </section>
    {coachPart && <section>
      <h2>From your coach</h2>
      <ul className="sheet-rows">{row(coachPart, withPunctuation(document, coachPart))}</ul>
    </section>}
    {sections.length > 0 && <section>
      <h2>Sections</h2>
      <ul className="sheet-rows">{sections.map(range => row(range, range.selection.kind === "section" ? document.sections[range.selection.index]?.title ?? range.text : range.text))}</ul>
    </section>}
    <section>
      <h2>Sentences</h2>
      {/* As the script has it, punctuation and all, as the coach's suggested part shows it. */}
      <ul className="sheet-rows">{sentences.map(range => row(range, range.selection.kind === "sentence" ? document.textOfSentence(range.selection.index).trim() : range.text))}</ul>
    </section>
  </Sheet>;
}
