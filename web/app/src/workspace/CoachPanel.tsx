// The coach panel: the stored thread as the student sees it (sentence labels as the script's words, offers after the
// answer that made them), and what its buttons do.
import { Fragment, useEffect, useMemo, useRef } from "react";
import type { MutableRefObject } from "react";
import { coachProblem, coachWaitText, drillPart, drillStillFits, skippedQuestions, useCoachThread, withoutSentenceLabels, type CoachProblem } from "../data/coach.ts";
import { useSettings, useSettingsActions } from "../data/settings.ts";
import { workspaceMessages, type WorkspaceMessage } from "../data/workspaceTabs.ts";
import { AiInline, AiText } from "../components/AiText.tsx";
import { useKeepFocus } from "../components/keepFocus.ts";
import { freeAIProviders } from "../backend/builtInAI.ts";
import type { Range } from "../../../src/Support/Range.ts";
import type { ScriptEditProposal } from "../../../src/CoachAgent/index.ts";
import type { ScriptDocument } from "../../../src/ScriptModel/index.ts";
import type { installWorkspace, LayoutTarget } from "./controller.ts";

export interface CoachPanel {
  messages: readonly WorkspaceMessage[];
  partial: string;
  /** What the thinking line says instead of its verbs while the reply is slow. */
  wait: string | undefined;
  notes: readonly string[];
  /** after: the message it follows (the end of the answer it was offered in); none means the end of the thread. */
  proposals: readonly (ScriptEditProposal & {after?: string | undefined})[];
  /** The part the coach offered to drill, while the script still reads as it did then. */
  drill: {reason: string; part: string} | undefined;
  deciding: string | undefined;
  problem: CoachProblem | undefined;
  /** The coach is still replying: its offers can't be answered until it has finished. */
  replying: boolean;
  /** The student's last message has no reply and none is coming (the page was closed while it was asked). */
  unanswered: boolean;
  onAccept(id: string): void;
  onReject(id: string): void;
  onRetry(): void;
  onDrill(): void;
  /** Allows the free AI on this device (the student's one tap of consent), then answers the waiting message. */
  onAllowFreeAI(): void;
  /** The focused button left with its offer (Use this, Keep mine, Drill this, Try again). */
  onFocusLost(): void;
}
/** The last message of the answer to `question`: the one before the student's next message, or none while that answer
 * is the latest (its offers stay at the end, where it is still being written). */
function answerEnd(messages: readonly WorkspaceMessage[], question: string | undefined): string | undefined {
  const at = messages.findIndex(message => message.id === question);
  if (at < 0) return undefined;
  const next = messages.findIndex((message, index) => index > at && message.role === "me");
  return next < 0 ? undefined : messages[next - 1]?.id;
}
function ProposalCard({proposal, panel}: {proposal: CoachPanel["proposals"][number]; panel: CoachPanel}) {
  return <div className="coach-proposal">
    <p className="coach-proposal-reason"><AiInline text={proposal.reason}/></p>
    <p className="coach-proposal-change"><del>{proposal.original}</del> <ins>{proposal.replacement}</ins></p>
    <div className="coach-proposal-actions">
      <button type="button" className="seg" disabled={panel.deciding !== undefined || panel.replying} onClick={() => panel.onReject(proposal.id)}>Keep mine</button>
      <button type="button" className="seg glass glass--tint glass--tint-inset" disabled={panel.deciding !== undefined || panel.replying} onClick={() => panel.onAccept(proposal.id)}>Use this</button>
    </div>
  </div>;
}
export function Coach({panel, layout}: {panel: CoachPanel; layout: LayoutTarget}) {
  const keepFocus = useKeepFocus(layout.coach, panel.onFocusLost);
  const skipped = skippedQuestions(panel.messages, "me");
  return (
<aside className="coach" id="coach" aria-label="Coach" inert={!layout.coach} {...keepFocus}>
    <div className="co-in">
      <header className="co-top"><button type="button" className="coach-mascot" id="coach-buddy" aria-label="Coach" tabIndex={-1}/><h2>Coach</h2><button className="glass round co-close" id="close-coach" data-liquid="" data-liquid-bezel="10" data-liquid-strength="10" data-liquid-frost="1" aria-label="Back to the script"><svg className="icon"><use href="#i-back"/></svg></button></header>
      <div className="thread" id="thread" tabIndex={-1} role="log" aria-live="polite" aria-label="Coach conversation">
        {/* The hint describes the message box; inside the live log it would be read out like a reply. */}
        {panel.messages.length === 0 && !panel.partial && <p className="coach-note" id="coach-hint" aria-hidden="true">Ask about your speech: a line that won't stick, how to open, or what judges might ask.</p>}
        {panel.messages.map(message => <Fragment key={message.id}>
          {message.role === "coach" ? <div className="said-coach"><AiText text={message.text}/></div> : <p className="said-me">{message.text}</p>}
          {skipped.has(message.id) && <p className="coach-note said-skipped">No reply</p>}
          {panel.proposals.filter(proposal => proposal.after === message.id).map(proposal => <ProposalCard key={proposal.id} proposal={proposal} panel={panel}/>)}
        </Fragment>)}
        {panel.notes.map(note => <p key={note} className="coach-note">{note}</p>)}
        {panel.partial && <div className="said-coach streaming"><AiText text={panel.partial}/></div>}
        {panel.drill && <div className="coach-proposal">
          <p className="coach-proposal-reason"><AiInline text={panel.drill.reason}/></p>
          <p className="coach-proposal-change">{panel.drill.part}</p>
          <div className="coach-proposal-actions">
            <button type="button" className="seg glass glass--tint glass--tint-inset" onClick={panel.onDrill}>Drill this</button>
          </div>
        </div>}
        {panel.proposals.filter(proposal => proposal.after === undefined).map(proposal => <ProposalCard key={proposal.id} proposal={proposal} panel={panel}/>)}
        {panel.unanswered && <div className="coach-offer"><p className="coach-note">This message has no reply yet.</p>
          <button type="button" className="seg" onClick={panel.onRetry}>Try again</button></div>}
        {panel.problem?.allowFreeAI && <div className="coach-offer"><p className="coach-note">{panel.problem.text} {panel.problem.fix}</p>
          <button type="button" className="seg" onClick={panel.onAllowFreeAI}>Turn on the free AI</button></div>}
        {panel.problem && !panel.problem.allowFreeAI && <div className="coach-error" role="alert"><p>{panel.problem.text}</p>{panel.problem.fix && <p className="coach-note">{panel.problem.fix}</p>}
          {panel.problem.retry && <button type="button" className="seg" onClick={panel.onRetry}>Try again</button>}
          {panel.problem.settings && <button type="button" className="seg" onClick={() => { window.location.hash = panel.problem!.settings!; }}>{panel.problem.settings.startsWith("#/settings/ai") ? "Open AI settings" : "Open settings"}</button>}</div>}
        <div className="coach-thinking" hidden aria-hidden="true"><span className="thinking-mascot"/><span className="thinking-wait">{panel.wait}</span><span className="thinking-verb"/></div>
      </div>
      <form className="composer glass glass--dense" id="composer" data-liquid="" data-liquid-bezel="14" data-liquid-strength="15.4" data-liquid-frost="3">
        <input type="text" placeholder="Ask your coach" aria-label="Message your coach" aria-describedby={panel.messages.length === 0 ? "coach-hint" : undefined} />
        <button className="send glass glass--tint glass--tint-inset" aria-label="Send"><svg className="icon"><use href="#i-up"/></svg></button>
      </form>
    </div>
  </aside>
); }

/** The open tab's coach: its panel, and a send that always reaches the current thread. */
export function useCoachPanel({scriptID, document, controller, openDrill}: {
  scriptID: string;
  document: ScriptDocument | undefined;
  controller: MutableRefObject<ReturnType<typeof installWorkspace> | undefined>;
  /** Opens Drill a part with these sentences chosen. */
  openDrill(sentences: Range): void;
}) {
  const coach = useCoachThread(scriptID);
  const settingsState = useSettings(), settingsData = useSettingsActions();
  const coachRef = useRef(coach);
  coachRef.current = coach;
  const coachDocument = document;
  // A message names sentences as the script read when it was first shown; a later edit doesn't rewrite it.
  const named = useRef(new Map<string, string>());
  const nameSentences = (id: string, text: string) => {
    if (!coachDocument) return withoutSentenceLabels(text);
    let shown = named.current.get(id);
    if (shown === undefined) named.current.set(id, shown = withoutSentenceLabels(text, coachDocument));
    return shown;
  };
  const coachMessages = useMemo(() => workspaceMessages(coach.state.messages)
    .map(message => message.role === "coach" ? {...message, text: nameSentences(message.id, message.text)} : message),
  [coach.state.messages, coachDocument]);
  const lastMessage = coachMessages.at(-1);
  // AI that is off on this device waits for the student's tap; it isn't a failure.
  const coachFailed = !!coach.state.error && !coachProblem(coach.state.error)?.allowFreeAI;
  const streaming = coach.state.partialReply !== "";
  // The controller animates bubbles and moves the buddy; tell it when the stored thread changes.
  const coachOffers = coach.state.proposals.length + (coach.state.drill ? 1 : 0);
  const coachProblemText = coach.state.error ? [coachProblem(coach.state.error)?.text, coachProblem(coach.state.error)?.fix].filter(Boolean).join(" ") : undefined;
  useEffect(() => {
    controller.current?.coachChanged({ count: coachMessages.length, last: lastMessage, sending: coach.state.sending, streaming, failed: coachFailed, problem: coachProblemText, offers: coachOffers });
  }, [coachMessages.length, lastMessage, coach.state.sending, streaming, coachFailed, coachProblemText, coachOffers]);
  // Each streamed chunk moves the buddy's mouth, so a long reply never leaves it frozen mid-word.
  const partialLength = coach.state.partialReply.length;
  const spokenLength = useRef(0);
  useEffect(() => {
    const chunk = partialLength - spokenLength.current;
    spokenLength.current = partialLength;
    if (chunk > 0) controller.current?.coachSpoke(chunk);
  }, [partialLength]);
  const coachDrill = coach.state.drill && coachDocument && drillStillFits(coach.state.drill, coachDocument) ? coach.state.drill : undefined;
  const panel: CoachPanel = {
    messages: coachMessages, partial: withoutSentenceLabels(coach.state.partialReply, coachDocument),
    wait: coach.state.wait && coachWaitText[coach.state.wait], notes: coach.state.providerNotes.map(note => note.text),
    // The same edit offered twice shows once (deciding it decides both: data/coach.ts).
    proposals: coach.state.proposals.filter((proposal, index, all) => all.findIndex(other => other.original === proposal.original && other.replacement === proposal.replacement) === index).map(proposal => ({...proposal, reason: nameSentences(proposal.id, proposal.reason), after: answerEnd(coachMessages, coach.state.askedFor.get(proposal.id))})),
    drill: coachDrill && coachDocument && {reason: withoutSentenceLabels(coachDrill.reason, coachDocument), part: drillPart(coachDocument, coachDrill.sentences)},
    deciding: coach.state.decidingProposal, problem: coachProblem(coach.state.error),
    replying: coach.state.sending,
    unanswered: !coach.state.loading && !coach.state.sending && !coach.state.error && lastMessage?.role === "me",
    onAccept: id => { void coach.accept(id).then(edit => {
      if (!edit) return;
      controller.current?.toast("Coach's edit used", {label: "Undo", run: () => {
        // Undo offers the edit again in the conversation, so focus goes back there.
        controller.current?.focusThread();
        void coach.undo(edit).then(back => { controller.current?.toast(back ? "Coach's edit undone" : "That edit can't be undone: those words have changed since."); },
          () => controller.current?.toast("That edit couldn't be undone. Change the words back in the script."));
      }});
    }); },
    // Keep mine is undone like Use this: the notice says what happened, and Undo offers the edit again.
    onReject: id => { void coach.reject(id).then(kept => {
      if (!kept) return;
      controller.current?.toast("Kept your words", {label: "Undo", run: () => {
        controller.current?.focusThread();
        void coach.offerAgain(id).then(back => { if (back) controller.current?.toast("The coach's edit is offered again"); });
      }});
    }); },
    onFocusLost: () => controller.current?.focusThread(),
    onRetry: () => { void coach.retry(); },
    onDrill: () => {
      if (!coachDrill) return;
      controller.current?.uncoverScript();
      openDrill(coachDrill.sentences);
    },
    onAllowFreeAI: () => {
      try { settingsData.setAllowedProviders([...settingsState.allowedProviders, ...freeAIProviders()]); }
      catch (error) { controller.current?.toast(error instanceof Error ? error.message : "Couldn't turn on the AI on this device."); return; }
      void coach.retry();
    },
  };
  return { panel, send: useRef((text: string) => { void coachRef.current.send(text); }).current };
}
