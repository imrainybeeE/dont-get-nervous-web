import type { TrendEvidence } from "../data/report.ts";
import { dateLabel, persistentRows } from "./evidence.ts";

type TakeNumber = (takeID: string) => number | undefined;

/** The chart's two ends: their days, or, when every take is from one day, which takes they are, numbered as in Takes. */
export function trendEnds(points: readonly { date: Date; takeID?: string }[], now = new Date(), numberOf?: TakeNumber): [string, string] {
  const first = points[0]!, last = points[points.length - 1]!;
  if (first.date.toDateString() !== last.date.toDateString()) return [dateLabel(first.date, now), dateLabel(last.date, now)];
  const number = (point: typeof first, fallback: number) => (point.takeID === undefined ? undefined : numberOf?.(point.takeID)) ?? fallback;
  return [`Take ${number(first, 1)}`, `Take ${number(last, points.length)}`];
}

export function Trends({ trends, numberOf }: { trends: TrendEvidence | undefined; numberOf?: TakeNumber }) {
  if (!trends || trends.trend.points.length < 2) return null;
  const { points } = trends.trend;
  const last = points[points.length - 1]!;
  const position = (value: number, index: number) => [index * 100 / (points.length - 1), 100 * (1 - value)] as const;
  const line = points.map((point, index) => position(point.fromMemory, index).join(",")).join(" ");
  const rows = persistentRows(trends);
  const measure = `${trends.paceUnit === "charactersPerMinute" ? "Characters" : "Words"} from memory in full runs`;
  return <section>
    <h2>Across your takes</h2>
    <p className="report-chart-measure" aria-hidden="true">{measure}</p>
    <div className="report-chart" role="img" aria-label={`${measure} across ${points.length} takes: ${points.map(point => Math.round(point.fromMemory * 100) + "%").join(", ")}`}>
      <div className="report-axis"><span>100%</span><span>50%</span><span>0%</span></div>
      <div className="report-plot">
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {[0, 50, 100].map(y => <line className="report-guide" key={y} x1="0" x2="100" y1={y} y2={y} vectorEffect="non-scaling-stroke"/>)}
          <polyline className="report-trend-line" points={line} fill="none" vectorEffect="non-scaling-stroke"/>
        </svg>
        <span className="report-last-point" style={{ top: (1 - last.fromMemory) * 100 + "%" }}/>
        <div className="report-dates">{trendEnds(points, undefined, numberOf).map(label => <span key={label}>{label}</span>)}</div>
      </div>
    </div>
    {rows.length > 0 && <div className="report-persistent">
      <h3>Sentences that keep going wrong</h3>
      {rows.map(row => <div key={row.sentence} className="report-row"><span className="report-sentence">{row.text}</span><span className="report-small">{row.detail}</span></div>)}
    </div>}
  </section>;
}
