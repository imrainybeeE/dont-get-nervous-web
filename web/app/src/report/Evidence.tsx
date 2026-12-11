import type { ReportEvidence, SentencePosition } from "../data/report.ts";
import { actionCounts, drillText, evidenceHeadline, fillerCounts, paceText, targetText, troubleRows } from "./evidence.ts";

export function Evidence({ evidence }: { evidence: ReportEvidence }) {
  const { report } = evidence;
  const fillers = fillerCounts(report);
  const counts = actionCounts(report);
  const target = targetText(report.targetDelta, report.reached);
  return <>
    <section className="report-headline">
      <h1>{evidenceHeadline(evidence)}</h1>
      {evidence.drill && <p>{drillText(evidence.drill)}</p>}
      {paceText(evidence) && <p>{paceText(evidence)}</p>}
      {target !== undefined && <p>{target}</p>}
      {counts && <p>{counts.charAt(0).toLocaleUpperCase() + counts.slice(1)}</p>}
    </section>
    <section aria-label="Take evidence">
      <dl className="report-numbers">
        <div><dt>Accuracy</dt><dd>{Math.round(report.accuracy * 100)}%</dd></div>
        <div><dt>Reached</dt><dd>{Math.round(report.reached * 100)}%</dd><dd className="report-small">{evidence.drill ? "of the part" : "of the script"}</dd></div>
        <div><dt>Long pauses</dt><dd>{report.longPauses.length}</dd></div>
        <div><dt>Fillers</dt><dd>{fillers.total}</dd>{fillers.total > 0 && <dd className="report-small">{fillers.top}</dd>}</div>
      </dl>
    </section>
  </>;
}

export function TroubleSpots({ evidence, onShowSentence }: { evidence: ReportEvidence; onShowSentence?: (position: SentencePosition) => void }) {
  const rows = troubleRows(evidence);
  return <section>
    <h2>Sentences to work on</h2>
    {/* Praise only a take that went the distance: a stopped one says less. */}
    {rows.length === 0 ? <p>{evidence.report.reached >= 0.9 ? "No sentence stood out. Nice and even." : "No sentence stood out in what you said."}</p> : <div className="report-rows">
      {rows.map(row => {
        const position = row.position;
        const contents = <><span className="report-sentence">{row.text}</span><span className="report-small">{row.detail}</span></>;
        return position
          ? <button type="button" className="report-row" key={row.sentence} disabled={!onShowSentence} onClick={() => onShowSentence?.(position)}>{contents}</button>
          : <div className="report-row" key={row.sentence}>{contents}</div>;
      })}
    </div>}
    {!evidence.matchesScript && <p className="report-small report-muted">The script changed since this take, so these can't link to it.</p>}
  </section>;
}
