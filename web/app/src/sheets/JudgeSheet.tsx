import { useEffect, useRef } from "react";
import { AiInline, AiText } from "../components/AiText.tsx";
import { Button } from "../components/Button.tsx";
import { coachWaitText } from "../data/coach.ts";
import { Segmented } from "../components/Segmented.tsx";
import { useJudgeRound, type JudgeFeedback, type JudgeRoundSnapshot, type JudgeSentence, type JudgeSession } from "../data/judge.ts";
import { fixBeside, settingsHash } from "../data/messages.ts";
import { useSettings, useSettingsActions } from "../data/settings.ts";
import { Buddy, type BuddyHandle } from "../mascot/Buddy.tsx";
import { toughness } from "../settings/ai.ts";
import { CheckIcon, CloseIcon, PartlyIcon } from "../icons/Icons.tsx";
import type { LiquidState } from "../mascot/liquid.ts";
import { Sheet } from "./Sheet.tsx";
import { freeAIProviders } from "../backend/builtInAI.ts";

const coverage: Record<JudgeFeedback["coverage"], string> = { strong: "Strong answer", partial: "Partly there", missing: "Missed it" };
const verdictMark: Record<JudgeFeedback["coverage"], React.ReactNode> = { strong: <CheckIcon/>, partial: <PartlyIcon/>, missing: <CloseIcon/> };
const day = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });

function face(state: JudgeRoundSnapshot): LiquidState {
  if (state.error) return "error";
  switch (state.phase) {
    case "asking": case "assessing": return "thinking";
    case "listening": return "listening";
    default: return "idle";
  }
}

function PastRounds({ rounds, current }: { rounds: readonly JudgeSession[]; current?: string | undefined }) {
  const answered = rounds.filter(round => round.id !== current).flatMap(round => round.exchanges.map(exchange => ({ round, exchange }))).filter(({ exchange }) => exchange.feedback);
  if (!answered.length) return null;
  return <section>
    <h2>Earlier questions</h2>
    <ul className="sheet-rows">
      {answered.slice(0, 12).map(({ round, exchange }) => <li key={exchange.id}>
        <details className="judge-past">
          <summary className="sheet-row">
            <span className="sheet-row-text"><AiInline text={exchange.question.text}/></span>
            <span><span className="judge-dot" data-verdict={exchange.feedback!.coverage} aria-hidden="true">{verdictMark[exchange.feedback!.coverage]}</span>{coverage[exchange.feedback!.coverage]} · {day.format(round.startedAt)}</span>
          </summary>
          <div className="judge-past-body">
            {exchange.answer?.text && <p><span className="sheet-small">You said</span> {exchange.answer.text}</p>}
            {exchange.feedback!.strengths.trim() && <div><span className="sheet-small">What worked</span> <AiText text={exchange.feedback!.strengths}/></div>}
            {exchange.feedback!.nextTime.trim() && <div><span className="sheet-small">Try next time</span> <AiText text={exchange.feedback!.nextTime}/></div>}
          </div>
        </details>
      </li>)}
    </ul>
  </section>;
}

/** The buddy becomes the judge: it asks one question about the open tab, listens to the spoken answer, then says how it landed. */
export function JudgeSheet({ scriptID, open, onClose, onShowSentence }: {
  scriptID: string; open: boolean; onClose(): void; onShowSentence(sentence: JudgeSentence): void;
}) {
  const round = useJudgeRound(scriptID);
  const { state } = round;
  const settings = useSettings(), settingsData = useSettingsActions();
  const buddy = useRef<BuddyHandle>(null);
  const close = () => { void round.stop(); onClose(); };
  // The judge's face answers the verdict once, when it arrives.
  const verdict = state.phase === "feedback" ? state.feedback?.coverage : undefined;
  useEffect(() => {
    // Its reaction is also what a screen reader hears, so every verdict gets one.
    if (verdict === "strong") buddy.current?.react("clean");
    else if (verdict === "missing") buddy.current?.react("stumble");
    else if (verdict === "partial") buddy.current?.react("wobble");
  }, [verdict]);

  const error = state.error?.message;
  const errorSettings = error ? settingsHash(error.action) : undefined;
  const busy = state.phase === "asking" || state.phase === "assessing";
  // Trying again only helps when the problem can pass (offline, busy); a missing key or provider needs Settings, and AI
  // that is off needs the student's one tap.
  const allowFreeAI = error?.action === "allowFreeAI";
  const canRetry = !allowFreeAI && (error?.action === "retry" || !errorSettings);
  const settingsButton = errorSettings && <Button key="settings" variant={canRetry ? "quiet" : undefined} className={canRetry ? undefined : "glass--tint sheet-primary"}
    onClick={() => { close(); window.location.hash = errorSettings; }}>{errorSettings.startsWith("#/settings/ai") ? "Open AI settings" : "Open settings"}</Button>;
  const turnOn = allowFreeAI && <Button key="allow" className="glass--tint sheet-primary" onClick={() => {
    settingsData.setAllowedProviders([...settings.allowedProviders, ...freeAIProviders()]);
    void round.retry();
  }}>Turn on the free AI</Button>;
  const footer = error
    ? <>
      {settingsButton}
      {turnOn}
      {canRetry && <Button key="retry" className="glass--tint sheet-primary" onClick={() => void round.retry()}>Try again</Button>}
    </>
    : state.phase === "listening" ? <>
      <Button key="skip" variant="quiet" onClick={() => void round.skipQuestion()}>Skip question</Button>
      <Button key="done" className="glass--tint sheet-primary" onClick={() => void round.finishAnswer()}>I'm done</Button>
    </>
    : busy ? <Button key="stop" variant="quiet" className="sheet-end" busy={state.stopping} onClick={() => void round.stop()}>Stop</Button>
    : <>
      <Button key="start" className="glass--tint sheet-primary" disabled={state.stopping} onClick={() => void round.start()}>{state.phase === "feedback" ? "Another question" : "Ask me a question"}</Button>
    </>;

  return <Sheet title="Judge round" open={open} onClose={close} footer={footer}>
    <section className="judge-stage" data-phase={state.phase}>
      <div className="judge-face-box"><Buddy ref={buddy} role="judge" state={face(state)} className="judge-face-large" /></div>
      {state.question && state.phase !== "idle"
        ? <h1 className="judge-question"><AiInline text={state.question.text}/></h1>
        : !error && <p>The judge asks one question about this speech. Answer it out loud, as you would on stage.</p>}
      {/* The same choice as Settings → AI, where it's chosen before the question is asked. */}
      {state.phase === "idle" && !error && <div className="judge-toughness">
        <Segmented label="Toughness" value={settings.ai.judgeDifficulty}
          options={(Object.keys(toughness) as (keyof typeof toughness)[]).map(value => ({ value, label: toughness[value].label }))}
          onChange={value => { if (value in toughness) void settingsData.setJudgeDifficulty(value as keyof typeof toughness).catch(() => undefined); }}/>
        <p className="sheet-small">{toughness[settings.ai.judgeDifficulty].description}</p>
      </div>}
      {state.phase === "asking" && <p role="status">{state.wait ? coachWaitText[state.wait] : "Thinking of a question…"}</p>}
      {state.phase === "listening" && state.question && <p className="sr-only" role="status"><AiInline text={state.question.text}/></p>}
      {(state.phase === "listening" || state.phase === "assessing" || state.phase === "feedback") && <div className="judge-answer-box">
        <span className="judge-label">Your answer</span>
        <p className={state.transcript ? "judge-answer" : "judge-answer judge-answer-empty"}>{state.transcript || "Answer out loud…"}</p>
      </div>}
      {state.phase === "assessing" && <p role="status">{state.wait ? coachWaitText[state.wait] : "Weighing your answer…"}</p>}
      {error && <div className="sheet-error" role="alert"><p>{error.text}</p>{(!canRetry || fixBeside(error, "Try again")) && <p>{error.fix}</p>}</div>}
    </section>
    {/* The verdict is one card, tinted by how the answer landed, with what to keep and what to try beside each other. */}
    {state.phase === "feedback" && state.feedback && <section className="judge-feedback judge-card" data-verdict={state.feedback.coverage}>
      <h2 className={`judge-verdict judge-verdict-${state.feedback.coverage}`}><span className="judge-mark" aria-hidden="true">{verdictMark[state.feedback.coverage]}</span>{coverage[state.feedback.coverage]}</h2>
      <div className="judge-card-columns">
        {state.feedback.strengths.trim() && <div><h3>What worked</h3><AiText text={state.feedback.strengths}/></div>}
        {state.feedback.nextTime.trim() && <div><h3>Try next time</h3><AiText text={state.feedback.nextTime}/></div>}
      </div>
      {state.feedbackSentences.length > 0 && <div>
        <h3>In your script</h3>
        <ul className="judge-quotes">{state.feedbackSentences.map(sentence => <li key={sentence.index}>
          <button type="button" className="judge-quote" onClick={() => { close(); onShowSentence(sentence); }}>
            <span className="judge-quote-text">{sentence.text}</span><span className="judge-quote-show">Show</span>
          </button>
        </li>)}</ul>
      </div>}
    </section>}
    {(state.phase === "idle" || state.phase === "feedback") && <PastRounds rounds={state.pastRounds} current={state.phase === "feedback" ? state.pastRounds[0]?.id : undefined} />}
  </Sheet>;
}
