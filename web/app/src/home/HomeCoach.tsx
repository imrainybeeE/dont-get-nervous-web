// The coach on Home, opened from the buddy: the same conversation as a speech's coach panel, about every speech at once.
import { Fragment, useEffect, useRef, useState } from "react";
import { coachProblem, coachWaitText, skippedQuestions, withoutSentenceLabels } from "../data/coach.ts";
import { AiText } from "../components/AiText.tsx";
import { useKeepFocus } from "../components/keepFocus.ts";
import { useHomeCoach } from "../data/homeCoach.ts";
import { useSettings, useSettingsActions } from "../data/settings.ts";
import { UpIcon } from "../icons/Icons.tsx";
import "../components/coachThread.css";
import "./homeCoach.css";
import { freeAIProviders } from "../backend/builtInAI.ts";

export function HomeCoach({ onError, onOpenSettings = hash => { window.location.hash = hash; } }: {
  onError?(message: string): void;
  /** Goes to a Settings page; Home's coach sheet closes first. */
  onOpenSettings?(hash: string): void;
}) {
  const { store, state } = useHomeCoach();
  const settings = useSettings(), settingsActions = useSettingsActions();
  const [draft, setDraft] = useState("");
  const thread = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const problem = coachProblem(state.error);
  useEffect(() => { input.current?.focus({ preventScroll: true }); }, []);
  // New words keep the latest message in view.
  useEffect(() => {
    const log = thread.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [state.messages.length, state.partialReply, problem?.text]);
  const send = () => {
    const text = draft.trim();
    if (!text || state.sending) return;
    setDraft("");
    void store.send(text);
  };
  const allowFreeAI = () => {
    try { settingsActions.setAllowedProviders([...settings.allowedProviders, ...freeAIProviders()]); }
    catch (error) { onError?.(error instanceof Error ? error.message : "Couldn't turn on the AI on this device."); return; }
    void store.retry();
  };
  // An offer's button goes once it is used ("Turn on the free AI", "Try again"): focus moves to the conversation,
  // which stays inside the coach's sheet on a phone.
  const keepFocus = useKeepFocus(true, () => thread.current?.focus({ preventScroll: true }));
  const skipped = skippedQuestions(state.messages, "user");
  return <section className="home-coach" aria-label="Coach" {...keepFocus}>
    <div className="thread" ref={thread} role="log" aria-live="polite" aria-label="Coach conversation" tabIndex={-1}>
      {state.messages.length === 0 && !state.partialReply && <p className="coach-note" id="home-coach-hint" aria-hidden="true">Ask about any of your speeches: which one to practise next, a line that won't stick, or how your rehearsals are going.</p>}
      {state.messages.map(message => message.role === "user"
        ? <Fragment key={message.id}><p className="said-me">{message.text}</p>{skipped.has(message.id) && <p className="coach-note said-skipped">No reply</p>}</Fragment>
        : <div key={message.id} className="said-coach"><AiText text={withoutSentenceLabels(message.text)}/></div>)}
      {state.partialReply && <div className="said-coach streaming"><AiText text={withoutSentenceLabels(state.partialReply)}/></div>}
      {state.sending && !state.partialReply && <p className="coach-note" role="status">{state.wait ? coachWaitText[state.wait] : "Thinking…"}</p>}
      {problem?.allowFreeAI && <div className="coach-offer"><p className="coach-note">{problem.text} {problem.fix}</p>
        <button type="button" className="seg" onClick={allowFreeAI}>Turn on the free AI</button></div>}
      {problem && !problem.allowFreeAI && <div className="coach-error" role="alert"><p>{problem.text}</p>{problem.fix && <p className="coach-note">{problem.fix}</p>}
        {problem.retry && <button type="button" className="seg" onClick={() => void store.retry()}>Try again</button>}
        {problem.settings && <button type="button" className="seg" onClick={() => onOpenSettings(problem.settings!)}>
          {problem.settings.startsWith("#/settings/ai") ? "Open AI settings" : "Open settings"}</button>}</div>}
    </div>
    <form className="composer glass glass--dense" onSubmit={event => { event.preventDefault(); send(); }}>
      <input ref={input} type="text" value={draft} onChange={event => setDraft(event.currentTarget.value)} placeholder="Ask about your speeches" aria-label="Message your coach"
        aria-describedby={state.messages.length === 0 ? "home-coach-hint" : undefined} />
      <button type="submit" className="send glass glass--tint glass--tint-inset" aria-label="Send" disabled={!draft.trim() || state.sending}><UpIcon/></button>
    </form>
  </section>;
}
