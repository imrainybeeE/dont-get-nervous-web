import { useEffect } from "react";
import { Button } from "../components/Button.tsx";
import { Slider } from "../components/Slider.tsx";
import { PauseIcon } from "../icons/Icons.tsx";
import { useTakePlayback, type OpenedTake } from "../data/takes.ts";
import type { StudentMessage } from "../data/messages.ts";
import type { SpeechParagraph, WordKind } from "../data/report.ts";

export function clockText(seconds: number) {
  const whole = Math.floor(Math.max(0, seconds));
  return Math.floor(whole / 60) + ":" + String(whole % 60).padStart(2, "0");
}

const kinds: readonly { kind: WordKind; label: string; spoken?: string }[] = [
  { kind: "memory", label: "From memory" },
  { kind: "read", label: "Read off the script" },
  { kind: "hinted", label: "Hinted", spoken: "hinted: " },
  { kind: "missed", label: "Missed", spoken: "missed: " },
  { kind: "unheard", label: "Not heard", spoken: "not heard: " },
];

/** The take, word by word: the script as it was said, each word marked by how it went. With a recording, a word
 *  plays the take from there, and the word being played is marked as it goes. */
export function Playback({ opened, active, renderError }: { opened: OpenedTake; active: boolean; renderError: (message: StudentMessage, retry: () => void) => React.ReactNode }) {
  const { state, controller } = useTakePlayback(opened);
  useEffect(() => { if (!active) controller.pause(); }, [active, controller]);
  const { detail, evidence } = opened;
  const speech = evidence.speech;
  const present = new Set(speech.flatMap(paragraph => paragraph.runs.flatMap(run => run.kind ? [run.kind] : [])));
  const ready = state.status === "ready";
  const play = (token: number) => {
    const time = detail.tokenTimes[token];
    if (!active || time === undefined || !Number.isFinite(time) || time < 0) return;
    controller.seek(time);
    controller.play();
  };
  return <section className="report-take">
    <h2>Word by word</h2>
    {present.size > 1 && <p className="report-key">
      {kinds.filter(item => present.has(item.kind)).map(item => <span key={item.kind} className={`report-kind-${item.kind}`}>{item.label}</span>)}
    </p>}
    {/* A demo take never has a recording, so it says so at once instead of loading first. */}
    {opened.demo ? <p className="report-small">Demo takes have no recording.</p>
      : (state.status === "idle" || state.status === "loading") ? <div className="glass report-playback" role="status">Loading the recording…</div>
      : state.status === "noAudio" ? <p className="report-small">This take has no recording.</p>
      : state.status === "remoteAudio" ? (state.canDownload
        ? <Button onClick={() => void controller.download()}>Download the recording</Button>
        : <p className="report-small">The recording is on another device.</p>)
      : state.status === "error" && state.message ? renderError(state.message, () => void (state.canDownload ? controller.download() : controller.load()))
      : ready && <div className="glass report-playback">
        <button type="button" className="glass round report-play" aria-label={state.isPlaying ? "Pause recording" : "Play recording"}
          onClick={state.isPlaying ? controller.pause : controller.play}>
          {state.isPlaying ? <PauseIcon/> : <svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5l12 7-12 7z"/></svg>}
        </button>
        <span className="report-time">{clockText(state.currentTime)} / {clockText(state.duration)}</span>
        <Slider className="report-seek" label="Seek recording" min={0} max={state.duration || 1} step={0.01} value={state.currentTime}
          formatValue={clockText} onChange={controller.seek}/>
      </div>}
    {speech.length > 0 && <SpeechMap speech={speech} current={ready ? state.currentWordIndex : undefined}
      playable={ready ? token => { const time = detail.tokenTimes[token]; return time !== undefined && Number.isFinite(time) && time >= 0; } : undefined}
      onPlay={play}/>}
  </section>;
}

function SpeechMap({ speech, current, playable, onPlay }: { speech: readonly SpeechParagraph[]; current: number | undefined; playable: ((token: number) => boolean) | undefined; onPlay(token: number): void }) {
  return <div className="report-words">
    {speech.map((paragraph, index) => <div key={index}>
      {paragraph.heading && <h3>{paragraph.heading}</h3>}
      <p>{paragraph.runs.map((run, runIndex) => {
        const spoken = kinds.find(item => item.kind === run.kind)?.spoken;
        return <span key={runIndex} className={run.kind && `report-kind-${run.kind}`}>
          {spoken && <span className="report-hidden">{spoken}</span>}
          {run.pieces.map((piece, pieceIndex) => piece.token === undefined ? piece.text
            : playable?.(piece.token)
              // A shortcut for the pointer: the keyboard has the play button and the seek slider, not a stop per word.
              ? <button key={pieceIndex} type="button" tabIndex={-1} className={current === piece.token ? "report-word-current" : undefined}
                  aria-current={current === piece.token ? "true" : undefined} onClick={() => onPlay(piece.token!)}>{piece.text}</button>
              : <span key={pieceIndex} className={current === piece.token ? "report-word-current" : undefined}>{piece.text}</span>)}
        </span>;
      })}</p>
    </div>)}
  </div>;
}
