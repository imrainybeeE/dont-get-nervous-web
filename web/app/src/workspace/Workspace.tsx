import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { frame } from "../motion/frame.ts";
import { useSlab } from "../slab/Slab.tsx";
import { useLiquidGlass } from "../glass/useLiquidGlass.ts";
import { ScriptView } from "../script/ScriptView.tsx";
import { Blackout } from "../blackout/Blackout.tsx";
import type { Tab } from "./types.ts";
import { initialLayout, installWorkspace, type LayoutTarget, type WorkspaceMode, type OpenMenu, type WorkspaceView, type Rename, type ToastAction, type ToastActions, type SheetKind } from "./controller.ts";
import { useDocumentActions, type DocumentView, type StoredScript } from "../data/documents.ts";
import { workspaceMessages, workspaceTabs, type WorkspaceMessage } from "../data/workspaceTabs.ts";
import { coachProblem, coachWaitText, drillPart, drillStillFits, skippedQuestions, useCoachThread, withoutSentenceLabels, type CoachProblem } from "../data/coach.ts";
import type { Range } from "../../../src/Support/Range.ts";
import { AiInline, AiText } from "../components/AiText.tsx";
import { useSettings, useSettingsActions } from "../data/settings.ts";
import type { ScriptEditProposal } from "../../../src/CoachAgent/index.ts";
import { caretFromClick, ScriptEditor, type ScriptEditorHandle } from "../editor/ScriptEditor.tsx";
import { keptTyping } from "../data/pendingTyping.ts";
import { AccountIcon } from "../icons/Icons.tsx";
import { IconButton } from "../components/IconButton.tsx";
import { Logo } from "../components/Logo.tsx";
import type { TakeReaction } from "../mascot/reactions.ts";
import { accountInitial, googleClientID, useAccount } from "../data/account.ts";
import { useDrafts, type NewTab } from "../data/documents.ts";
import { useBackend } from "../backend/BackendContext.tsx";
import { RehearsalController } from "../data/rehearsal.ts";
import { LiveWorkspaceSession } from "../data/liveSession.ts";
import { TakeMode } from "../../../src/RehearsalAnalysis/index.ts";
import type { ScriptDocument } from "../../../src/ScriptModel/index.ts";
import type { ScriptSession } from "../script/ScriptView.tsx";
import type { RehearsalSession } from "../../../src/Rehearsal/index.ts";
import { ReportSheet } from "../report/ReportSheet.tsx";
import { ToastBridge } from "../components/Toast.tsx";
import { CopyName } from "../components/CopyName.tsx";
import { appearanceData } from "../data/appearance.ts";
import { showSentence } from "./showSentence.ts";
import { TakesSheet } from "../sheets/TakesSheet.tsx";
import { ScriptOptionsSheet } from "../sheets/ScriptOptionsSheet.tsx";
import { previewLine } from "../settings/FadePreview.tsx";
import { DrillSheet } from "../sheets/DrillSheet.tsx";
import { JudgeSheet } from "../sheets/JudgeSheet.tsx";
import { RecoveryNotice } from "./RecoveryNotice.tsx";
import { noticeName } from "../data/shortTitle.ts";
import { watchTakeSounds } from "../sound/sounds.ts";
import { createDrill, drillRanges } from "../data/drill.ts";
import "./sentence.css";
import "../components/coachThread.css";
import "./workspace.css";
import { useKeepFocus } from "../components/keepFocus.ts";
import { freeAIProviders } from "../backend/builtInAI.ts";

function Symbols() { return (
<svg width="0" height="0" style={{position:"absolute"}} aria-hidden="true">
  <defs>
    <symbol id="i-side" viewBox="0 0 24 24"><rect x="3.5" y="5" width="17" height="14" rx="3.5"/><path d="M9.5 5v14"/></symbol>
    <symbol id="i-coach" viewBox="0 0 24 24"><rect x="3.5" y="5" width="17" height="14" rx="3.5"/><path d="M14.5 5v14"/></symbol>
    <symbol id="i-mic" viewBox="0 0 24 24"><rect x="9" y="3.5" width="6" height="10.5" rx="3"/><path d="M6 11.5a6 6 0 0 0 12 0M12 17.5V20.5"/></symbol>
    <symbol id="i-stop" viewBox="0 0 24 24"><rect x="7" y="7" width="10" height="10" rx="2.5" fill="currentColor" stroke="none"/></symbol>
    <symbol id="i-pause" viewBox="0 0 24 24"><rect x="7.5" y="6.5" width="3" height="11" rx="1" fill="currentColor" stroke="none"/><rect x="13.5" y="6.5" width="3" height="11" rx="1" fill="currentColor" stroke="none"/></symbol>
    <symbol id="i-play" viewBox="0 0 24 24"><path d="M8.5 6.5v11l9-5.5z" fill="currentColor" stroke="none"/></symbol>
    <symbol id="i-blackout" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor"/></symbol>
    <symbol id="i-more" viewBox="0 0 24 24"><circle cx="6" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="18" cy="12" r="1.5" fill="currentColor" stroke="none"/></symbol>
    <symbol id="i-back" viewBox="0 0 24 24"><path d="M14.5 6 8.5 12l6 6"/></symbol>
    <symbol id="i-fwd" viewBox="0 0 24 24"><path d="M9.5 6l6 6-6 6"/></symbol>
    <symbol id="i-plus" viewBox="0 0 24 24"><path d="M12 6v12M6 12h12"/></symbol>
    <symbol id="i-up" viewBox="0 0 24 24"><path d="M12 18.5V6M6.5 11.5 12 6l5.5 5.5"/></symbol>
    <symbol id="i-target" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/></symbol>
    <symbol id="i-gavel" viewBox="0 0 24 24"><path d="m14 5 5 5M11.5 7.5l5 5M13 6.5l-6 6 4.5 4.5 6-6M9.25 14.75 4 20"/></symbol>
    <symbol id="i-wave" viewBox="0 0 24 24"><path d="M4 12h1.5M8 8.5v7M12 5.5v13M16 8.5v7M19.5 10.5v3"/></symbol>
    <symbol id="i-pencil" viewBox="0 0 24 24"><path d="M15.5 5.5l3 3L9 18l-4 1 1-4z"/></symbol>
    <symbol id="i-trash" viewBox="0 0 24 24"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12M10.5 10.5v5M13.5 10.5v5"/></symbol>
    <symbol id="i-sync" viewBox="0 0 24 24"><path d="M5 12a7 7 0 0 1 12-4.9L19 9M19 5v4h-4M19 12a7 7 0 0 1-12 4.9L5 15M5 19v-4h4"/></symbol>
    <symbol id="i-gear" viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M12 3.5v2M12 18.5v2M3.5 12h2M18.5 12h2M6 6l1.4 1.4M16.6 16.6 18 18M6 18l1.4-1.4M16.6 7.4 18 6"/></symbol>
  </defs>
</svg>
); }
function Sidebar({title, tabs, current, rename, layout, menu, keyFor, initial}: {title: string; tabs: readonly Tab[]; current: string; rename: Rename | undefined; layout: LayoutTarget; menu: OpenMenu; keyFor: (id: string) => string; initial: string | undefined}) { return (
<aside className="sidebar" id="sidebar" aria-label="Document" inert={!layout.side}>
    <div className="sb-in">
      <header className="sb-top" id="sb-top">
        <Logo/>
        <button className="glass round account" id="account" data-liquid="" data-liquid-bezel="10" data-liquid-strength="11" data-liquid-frost="2" aria-label="Account and settings" aria-haspopup="menu" aria-expanded={menu === "account-menu"}>{initial ?? <AccountIcon />}</button>
      </header>
      <p className="doc-name">{title}</p>
      <ul className="tabs" id="tabs">
        <span className="lens glass" aria-hidden="true" data-liquid="" data-liquid-bezel="10" data-liquid-strength="8" data-liquid-frost="0"></span>
        {tabs.map(tab => <li key={keyFor(tab.id)}>{rename?.id === tab.id
          ? <div className="tab renaming" data-id={tab.id} aria-current={current === tab.id ? "page" : undefined}><input defaultValue={rename.fresh ? "" : tab.name} placeholder="Tab name" aria-label="Tab name" /></div>
          : <button className="tab" data-id={tab.id} title={tab.name} aria-label={tab.name} aria-current={current === tab.id ? "page" : undefined}><CopyName name={tab.name}/></button>}</li>)}
      </ul>
      <button className="glass round sb-close" id="close-sidebar" data-liquid="" data-liquid-bezel="10" data-liquid-strength="10" data-liquid-frost="1" aria-label="Back to the script"><svg className="icon"><use href="#i-fwd"/></svg></button>
      <button className="add-tab" id="add-tab"><svg className="icon"><use href="#i-plus"/></svg>Add tab</button>
    </div>
  </aside>
); }
interface CoachPanel {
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
function Coach({panel, layout}: {panel: CoachPanel; layout: LayoutTarget}) {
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
// Shortcuts take ⌘ on Apple devices and Ctrl elsewhere (Chromebooks, Windows); the tooltips name the right one.
const modifier = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl+";
function Toolbar({layout, menu, mode, blank}: {layout: LayoutTarget; menu: OpenMenu; mode: WorkspaceMode; blank: boolean}) { const rehearsing = mode === "rehearse"; return <>
<div className="toolbar glass glass--dense" id="toolbar" inert={layout.covered} role="toolbar" aria-label="Script actions" data-liquid="" data-liquid-bezel="14" data-liquid-strength="15.4" data-liquid-frost="3">
      <span className="press-lens" aria-hidden="true"></span>
      <button className="seg" id="toggle-sidebar" aria-controls="sidebar" aria-expanded={layout.side} inert={rehearsing} aria-label="Sidebar" title={`Sidebar (${modifier}\\)`}><svg className="icon"><use href="#i-side"/></svg></button>
      <button className={rehearsing ? "seg wide glass--tint-whole" : "seg wide glass glass--tint glass--tint-inset glass--tint-soft"} id="rehearse" aria-disabled={blank || undefined} title={blank ? "Write your speech in this tab to rehearse it" : rehearsing ? "Stop (R)" : "Rehearse (R)"} aria-label={rehearsing ? "Stop" : "Rehearse"}><span className="swap" aria-hidden="true"><svg className="icon mic"><use href="#i-mic"/></svg><svg className="icon stop"><use href="#i-stop"/></svg></span><span className="swap labels" aria-hidden="true"><span className="start-label">Rehearse</span><span className="stop-label">Stop</span></span></button>
      <button className="seg" id="blackout" aria-disabled={blank || undefined} inert={rehearsing} aria-label="Blackout" title={blank ? "Write your speech in this tab to rehearse it" : "Blackout (B)"}><svg className="icon"><use href="#i-blackout"/></svg></button>
      <button className="seg" id="toggle-coach" aria-controls="coach" aria-expanded={layout.coach} inert={rehearsing} aria-label="Coach" title={`Coach (${modifier}J)`}><svg className="icon"><use href="#i-coach"/></svg></button>
      <button className="seg" id="more" inert={rehearsing} aria-label="More" aria-haspopup="menu" aria-expanded={menu === "more-menu"} title="More"><svg className="icon"><use href="#i-more"/></svg></button>
    </div>
    <div className="listening glass glass--dense" id="listening" data-liquid="" data-liquid-bezel="14" data-liquid-strength="15.4" data-liquid-frost="3" hidden>
      <span className="rec" aria-hidden="true"></span><span className="ls-word" role="status">Listening</span>
      <span className="meter" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>
      <span className="time" aria-hidden="true">0:00</span>
      <span className="ls-pace" hidden></span>
      <button type="button" className="ls-pause" id="pause" aria-label="Pause" title="Pause (Space)"><span className="swap" aria-hidden="true"><svg className="icon pause"><use href="#i-pause"/></svg><svg className="icon play"><use href="#i-play"/></svg></span></button>
    </div>
    
</>; }
function Menus({email, blank}: {email: string | undefined; blank: boolean}) { return <>
<div className="menu glass glass--dense" id="more-menu" role="menu" tabIndex={-1} data-liquid="" data-liquid-bezel="18" data-liquid-strength="15.4" data-liquid-frost="10" hidden>
    {/* A tab with no words yet has nothing to drill or be asked about; its takes and options are still there. */}
    <button role="menuitem" data-act="drill" aria-disabled={blank || undefined}><svg className="icon"><use href="#i-target"/></svg>Drill a part</button>
    <button role="menuitem" data-act="judge" aria-disabled={blank || undefined}><svg className="icon"><use href="#i-gavel"/></svg>Judge round</button>
    <button role="menuitem" data-act="takes"><svg className="icon"><use href="#i-wave"/></svg>Takes</button>
    <button role="menuitem" data-act="rename"><svg className="icon"><use href="#i-pencil"/></svg>Rename tab</button>
    <button role="menuitem" data-act="delete"><svg className="icon"><use href="#i-trash"/></svg>Delete tab</button>
    <button role="menuitem" data-act="options"><svg className="icon"><use href="#i-gear"/></svg>Script options</button>
  </div>
  <div className="menu glass glass--dense" id="account-menu" role="menu" tabIndex={-1} data-liquid="" data-liquid-bezel="18" data-liquid-strength="15.4" data-liquid-frost="10" hidden>
    {email ? <div className="menu-note" role="none">Signed in as <b>{email}</b></div>
      : googleClientID && <button role="menuitem" data-act="sign-in"><svg className="icon" aria-hidden="true"><use href="#i-sync"/></svg>Sign in to sync</button>}
    <button role="menuitem" data-act="settings"><svg className="icon" aria-hidden="true"><use href="#i-gear"/></svg>Settings</button>
  </div>

</>; }

const isTemp = (id: string) => id.startsWith("new-");
/** An earlier notice: a question has no time limit and goes when its take ends. */
type EarlierNotice = {id: number; text: string; actions: readonly ToastAction[]; question: boolean};
const maxEarlier = 3;
const actionList = (action: ToastActions | undefined): readonly ToastAction[] => action === undefined ? [] : "label" in action ? [action] : action;
/** Demo takes replay the script with "afternoon" said for its first "morning", so a miss shows. */
function demoSlip(document: ScriptDocument) {
  const index = document.tokens.findIndex(token => token.text.toLowerCase() === "morning");
  return index < 0 ? {} : { demoTranscript: { swapWord: { index, replacement: "afternoon" } } };
}
const tabHash = (documentID: string, scriptID: string) => `#/doc/${documentID}/${scriptID}`;

export function Workspace({document: doc, tab: openTab}: {document: DocumentView; tab: StoredScript; draft?: Readonly<NewTab> | undefined}) {
  const actions = useDocumentActions();
  const account = useAccount(googleClientID ? {clientID: googleClientID} : undefined);
  const backend = useBackend();
  const [parseCache] = useState(() => ({}));
  const stored = workspaceTabs(doc, parseCache);
  const [layout, setLayout] = useState(initialLayout);
  const [mode, setMode] = useState<WorkspaceMode>("read");
  const [menu, setMenu] = useState<OpenMenu>();
  const [tabs, setTabs] = useState<readonly Tab[]>(stored);
  const [current, setCurrent] = useState(openTab.script.id);
  const [rename, setRename] = useState<Rename>();
  const [toast, setToast] = useState<{text: string; actions: readonly ToastAction[]}>({text: "", actions: []});
  // Earlier notices whose Undo (or question) still had time when a new one arrived: stacked above it, newest lowest.
  const [earlier, setEarlier] = useState<readonly EarlierNotice[]>([]);
  const earlierTimers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  const earlierCount = useRef(0);
  const dropEarlier = (id: number) => {
    clearTimeout(earlierTimers.current.get(id)); earlierTimers.current.delete(id);
    setEarlier(list => list.filter(notice => notice.id !== id));
  };
  useEffect(() => () => earlierTimers.current.forEach(clearTimeout), []);
  // The earlier notice sits on top of the current one, whatever its height.
  useLayoutEffect(() => {
    const current = document.getElementById("toast"), app = document.getElementById("app");
    if (!current || !app) return;
    const measure = () => app.style.setProperty("--space-toast-height", `${current.offsetHeight}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(current);
    return () => observer.disconnect();
  }, []);
  const [session, setSession] = useState<ScriptSession>();
  const [blackout, setBlackout] = useState<RehearsalSession>();
  const blackoutNow = useRef(blackout);
  blackoutNow.current = blackout;
  // Blackout's take makes the same word and miss sounds as a rehearsal (when Sounds is on).
  useEffect(() => blackout && watchTakeSounds(blackout), [blackout]);
  /** The latest document, for the view's methods (made once): each tab's target time. */
  const docNow = useRef(doc);
  docNow.current = doc;
  const storedNow = useRef(stored);
  storedNow.current = stored;
  /** A tab with a target time rehearses as a timed run, so pace shows and the report compares against it. */
  const modeFor = (tabID: string) => {
    const target = docNow.current.tabs.find(t => t.script.id === tabID)?.targetDuration;
    return target && target > 0 ? TakeMode.timed(target) : TakeMode.fullRun;
  };
  /** returnTo: the take whose report closed back to Takes. */
  const [sheet, setSheet] = useState<{kind: SheetKind; scriptID: string; open: boolean; pick?: Range; returnTo?: string}>();
  /** fromTakes: opened from the Takes list, which it goes back to when it closes. */
  const [report, setReport] = useState<{scriptID: string; takeID: string; demo: boolean; open: boolean; reaction?: TakeReaction | undefined; fromTakes?: boolean}>();
  /** The Blackout take being saved; the report opens on it once the light is back. */
  const blackoutTake = useRef<Promise<string | undefined>>(undefined);
  /** Blackout takes Start over already threw away. */
  const thrownAway = useRef(new Set<string>());
  /** The drill chosen in the Drill sheet; the next Rehearse on its tab runs it. */
  const nextDrill = useRef<{tabID: string; controller: RehearsalController}>(undefined);
  // The stored document is the truth; tabs still being created or renamed here stay until the store catches up.
  const pending = useRef(new Map<string, Promise<string | undefined>>());
  /** A created tab keeps its temporary row key, so the row (and a rename in progress) isn't rebuilt when its id changes. */
  const rowKeys = useRef(new Map<string, string>());
  const keyFor = (id: string) => rowKeys.current.get(id) ?? id;
  const [syncedDoc, setSyncedDoc] = useState(doc);
  if (syncedDoc !== doc) {
    setSyncedDoc(doc);
    const temps = tabs.filter(t => isTemp(t.id) && pending.current.has(t.id));
    // A tab this view is still creating can reach the store before its temporary id is swapped out; hold it back.
    const known = temps.length ? stored.filter(t => tabs.some(seen => seen.id === t.id)) : stored;
    setTabs([...known, ...temps]);
  }
  const [routeTab, setRouteTab] = useState(openTab.script.id);
  if (routeTab !== openTab.script.id) { setRouteTab(openTab.script.id); setCurrent(openTab.script.id); }
  const { drafts } = useDrafts();
  const editor = useRef<ScriptEditorHandle>(null);
  const [editing, setEditing] = useState<{tabID: string; caret?: number | undefined}>();
  const coach = useCoachThread(openTab.script.id);
  const settingsState = useSettings(), settingsData = useSettingsActions();
  const coachRef = useRef(coach);
  coachRef.current = coach;
  const coachDocument = tabs.find(t => t.id === openTab.script.id)?.document;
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
  const coachPanel: CoachPanel = {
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
      flushSync(() => setSheet({kind: "drill", scriptID: openTab.script.id, open: true, pick: coachDrill.sentences}));
    },
    onAllowFreeAI: () => {
      try { settingsData.setAllowedProviders([...settingsState.allowedProviders, ...freeAIProviders()]); }
      catch (error) { controller.current?.toast(error instanceof Error ? error.message : "Couldn't turn on the AI on this device."); return; }
      void coach.retry();
    },
  };
  const slab = useRef<HTMLElement>(null);
  const controller = useRef<ReturnType<typeof installWorkspace> | undefined>(undefined);
  const view = useRef<WorkspaceView>({
    layout, mode, openMenu: menu, tabs, current, rename: undefined,
    changeLayout(next) {
      if (this.layout.side === next.side && this.layout.coach === next.coach && this.layout.covered === next.covered) return;
      this.layout = next; flushSync(() => setLayout(next));
    },
    changeMode(next) { if (this.mode !== next) { this.mode = next; flushSync(() => setMode(next)); } },
    changeMenu(next) { if (this.openMenu !== next) { this.openMenu = next; flushSync(() => setMenu(next)); } },
    changeTabs(next, id, editing) {
      const previous = this.tabs, switched = this.current !== id;
      this.tabs = next; this.current = id; this.rename = editing;
      flushSync(() => {
        setTabs(next); setCurrent(id); setRename(editing);
        if (switched) { setSession(undefined); setSheet(s => s && {...s, open: false}); setReport(r => r && {...r, open: false}); }
      });
      persist.current(previous, next, id);
    },
    session(next) { flushSync(() => setSession(next)); },
    sendCoach(text) { void coachRef.current.send(text); },
    toast(text, action) { flushSync(() => setToast({text, actions: actionList(action)})); },
    keepEarlierToast(text, action, ms) {
      const id = ++earlierCount.current;
      setEarlier(list => [...list, {id, text, actions: actionList(action), question: ms === undefined}].slice(-maxEarlier));
      if (ms !== undefined) earlierTimers.current.set(id, setTimeout(() => dropEarlier(id), ms));
    },
    clearEarlierToast() { setEarlier(list => list.filter(notice => !notice.question)); },
    blackout(next) { flushSync(() => setBlackout(next)); },
    flushEdits() { return editor.current?.save() ?? Promise.resolve(); },
    createRehearsal(tabID) {
      const document = this.tabs.find(t => t.id === tabID)?.document;
      if (!document || isTemp(tabID)) return undefined;
      const drill = nextDrill.current?.tabID === tabID ? nextDrill.current.controller : undefined;
      nextDrill.current = undefined;
      const options = backend.demoMode ? demoSlip(document) : {};
      const library = backend.takeLibrary(backend.demoMode);
      return new LiveWorkspaceSession(drill ?? new RehearsalController(backend, tabID, modeFor(tabID), options), document,
        take => library.takes.report(take.id));
    },
    openSheet(kind) {
      flushSync(() => { setReport(r => r && {...r, open: false}); setSheet({kind, scriptID: this.current, open: true}); });
    },
    showReport(takeID, demo = backend.demoMode, reaction) {
      flushSync(() => setReport({scriptID: this.current, takeID, demo, open: true, reaction}));
    },
    async createBlackout(tabID) {
      const document = this.tabs.find(t => t.id === tabID)?.document;
      if (!document || isTemp(tabID)) throw new Error("This tab has no script to rehearse yet.");
      return backend.createRehearsalSession(tabID, modeFor(tabID), { blackout: true, autoHints: appearanceData().getSnapshot().blackoutHints, ...(backend.demoMode ? demoSlip(document) : {}) });
    },
  });
  view.current.tabs = tabs;
  view.current.current = current;
  const fail = (message: string) => controller.current?.toast(message);
  /** The store refused a tab change: say so, and show the stored tabs again (with those still being created). */
  const revert = (message: string) => {
    fail(message);
    const v = view.current;
    v.tabs = [...storedNow.current, ...v.tabs.filter(t => isTemp(t.id) && pending.current.has(t.id))];
    const routed = window.location.hash.split("/")[3];
    if (!v.tabs.some(t => t.id === v.current)) v.current = v.tabs.find(t => t.id === routed)?.id ?? v.tabs[0]?.id ?? v.current;
    if (v.rename && !v.tabs.some(t => t.id === v.rename?.id)) v.rename = undefined;
    flushSync(() => { setTabs(v.tabs); setCurrent(v.current); setRename(v.rename); });
  };
  /** Saves what the controller just changed: new, renamed and deleted tabs, and which tab is open. */
  const persist = useRef<(previous: readonly Tab[], next: readonly Tab[], id: string) => void>(() => {});
  persist.current = (previous, next, id) => {
    const real = (tabID: string) => isTemp(tabID) ? pending.current.get(tabID) ?? Promise.resolve(undefined) : Promise.resolve(tabID);
    for (const added of next.filter(t => !previous.some(p => p.id === t.id) && isTemp(t.id))) {
      pending.current.set(added.id, actions.addTab(doc.id, {title: added.name}).then(result => {
        if (!result.ok) { pending.current.delete(added.id); revert("That tab couldn't be added. Try again."); return undefined; }
        const realID = result.value.script.id, v = view.current;
        rowKeys.current.set(realID, added.id);
        const swap = (t: Tab) => t.id === added.id ? {...t, id: realID} : t;
        v.tabs = v.tabs.map(swap);
        if (v.current === added.id) v.current = realID;
        if (v.rename?.id === added.id) v.rename = {...v.rename, id: realID};
        flushSync(() => { setTabs(v.tabs); setCurrent(v.current); setRename(v.rename); });
        pending.current.delete(added.id);
        if (v.current === realID) window.location.replace(tabHash(doc.id, realID));
        return realID;
      }));
    }
    for (const removed of previous.filter(p => !next.some(t => t.id === p.id))) {
      void real(removed.id).then(async tabID => {
        if (!tabID) return;
        const result = await actions.deleteTab(tabID);
        if (!result.ok) { revert("That tab couldn't be deleted. Try again."); return; }
        if (isTemp(removed.id)) return; // a new tab cancelled before it had a name
        const undo = result.value;
        controller.current?.toast(`Deleted “${noticeName(removed.name)}”`, {label: "Undo", run: () => {
          // Back on the restored tab, where the student was.
          void undo().then(back => { if (!back.ok) fail("That tab couldn't be restored."); else window.location.hash = tabHash(doc.id, tabID); });
        }});
      });
    }
    for (const tab of next) {
      const before = previous.find(p => p.id === tab.id);
      if (before && before.name !== tab.name) {
        void real(tab.id).then(async tabID => {
          if (tabID && !(await actions.renameTab(tabID, tab.name)).ok) revert("That name couldn't be saved. Try again.");
        });
      }
    }
    // Same tabs in a new order: a drag or Alt+Up/Down.
    const reordered = previous.length === next.length && previous.some((tab, i) => next[i]?.id !== tab.id)
      && previous.every(tab => next.some(t => t.id === tab.id));
    if (reordered) {
      void actions.reorderTabs(doc.id, next.filter(t => !isTemp(t.id)).map(t => t.id))
        .then(result => { if (!result.ok) revert("That order couldn't be saved. Try again."); });
    }
    if (!isTemp(id) && id !== openTab.script.id && next.some(t => t.id === id)) window.location.hash = tabHash(doc.id, id);
  };
  /** Blackout finishes its own session and keeps only the line it drew; finish() returns the same result again to save. */
  const saveBlackout = async (session: RehearsalSession): Promise<string | undefined> => {
    try {
      if (!session.tokens.some(token => token.status.kind !== "pending")) {
        // Left before saying anything: nothing to keep, and no report to open. Said as Rehearse says it.
        await backend.discardRehearsal(session.takeID);
        controller.current?.toast("Nothing was heard, so that take wasn't kept.");
        return undefined;
      }
      // Left in its first seconds: a false start, as in Rehearse.
      if (session.elapsed < LiveWorkspaceSession.shortest && session.tokens.at(-1)?.status.kind === "pending") {
        await backend.discardRehearsal(session.takeID);
        controller.current?.toast("That take was too short to keep.");
        return undefined;
      }
      return (await backend.saveRehearsal(await session.finish())).id;
    } catch {
      controller.current?.toast("That Blackout take couldn't be saved.");
      return undefined;
    }
  };
  /** Start over in Blackout: the old take is thrown away (releasing its lock) before the next one is made. */
  const startBlackoutOver = async (old: RehearsalSession) => {
    thrownAway.current.add(old.takeID);
    await backend.discardRehearsal(old.takeID).catch(() => undefined);
    try {
      const next = await view.current.createBlackout(view.current.current);
      // Left Blackout while the new take was being made: it never starts, so throw it away too.
      if (blackoutNow.current !== old) { await backend.discardRehearsal(next.takeID).catch(() => undefined); return; }
      setBlackout(next);
    } catch {
      controller.current?.toast("Blackout couldn't start again. Try again.");
      controller.current?.leaveBlackout();
    }
  };
  const closeReport = () => setReport(r => r && {...r, open: false});
  const closeSheet = () => setSheet(s => s && {...s, open: false});
  useSlab(slab, frame);
  useLiquidGlass();
  useLayoutEffect(() => {
    const active = installWorkspace(view.current);
    controller.current = active;
    return () => { active.dispose(); controller.current = undefined; };
  }, []);
  useLayoutEffect(() => { controller.current?.followTab(); }, [current, tabs]);
  const tab = tabs.find(item => item.id === current);
  const draft = drafts.find(d => d.id === current)?.fields;
  // Typing kept as the page closed, before it reached a draft (data/pendingTyping.ts), reopens the editor with it;
  // the editor stages it, in order with any later typing.
  const staged = draft?.body ?? tab?.script?.body ?? "";
  const kept = tab ? keptTyping(tab.id) : undefined;
  const recovered = kept !== undefined && kept !== staged ? kept : undefined;
  const editingHere = editing?.tabID === current || draft?.body !== undefined || recovered !== undefined;
  return <>
    <Symbols />
    <div className="app" id="app" data-mode={mode === "rehearse" ? mode : undefined} inert={!!blackout}>
      <Sidebar title={doc.title} tabs={tabs} current={current} rename={rename} layout={layout} menu={menu} keyFor={keyFor} initial={accountInitial(account.email)} />
      <main className="slab" id="slab" data-surface="slab" aria-label="Script" ref={slab}>
        <Toolbar layout={layout} mode={mode} menu={menu} blank={!tab?.document} />
        {/* The keyboard's way into the editor; clicking the script does the same with a pointer. */}
        {tab?.document && mode === "read" && !blackout && !(editingHere && !isTemp(tab.id))
          && <button type="button" className="script-edit" onClick={() => setEditing({tabID: tab.id})}>Edit script</button>}
        <article className="script" id="script" inert={layout.covered}>
          {mode === "read" && <RecoveryNotice toast={(text, action) => controller.current?.toast(text, action)}
            onKept={(takeID, scriptID) => {
              const here = scriptID === view.current.current;
              if (here) controller.current?.toast("Take kept", {label: "See report", run: () => view.current.showReport(takeID)});
              else controller.current?.toast("Take kept. It's in that tab's Takes.");
              // The notice's See report is the next step, so it takes focus; without one, focus goes back to the script.
              requestAnimationFrame(() => {
                const report = here ? document.querySelector<HTMLElement>("#toast:not([hidden]) .toast-action") : null;
                if (report) report.focus(); else controller.current?.refocus();
              });
            }}
            onThrown={() => requestAnimationFrame(() => controller.current?.refocus())} />}
          {tab && (editingHere || !tab.document) && mode === "read" && !isTemp(tab.id)
            ? <div className="col" id="col"><ScriptEditor ref={editor} key={tab.id} scriptID={tab.id} lang={tab.script?.language ?? "en"}
                initial={recovered ?? staged} staged={staged} stored={tab.script?.body ?? ""} caret={editing?.tabID === tab.id ? editing.caret : undefined}
                onDone={byKey => {
                  flushSync(() => setEditing(undefined));
                  // Escape leaves the editor but stays on the script, so the keyboard isn't sent back to the page's start.
                  // Focusable only while it holds that focus, so clicks on the script still behave as clicks on the page.
                  const script = byKey ? document.getElementById("script") : null;
                  if (script) {
                    // Safari types into the caret's field even when focus is elsewhere, so the caret goes too.
                    getSelection()?.removeAllRanges();
                    script.tabIndex = -1;
                    script.addEventListener("blur", () => script.removeAttribute("tabindex"), {once: true});
                    script.focus({preventScroll: true});
                  }
                }} /></div>
            : tab?.document
              ? <div className="script-read" onClick={event => {
                  if (mode !== "read" || blackout || !tab.document) return;
                  const column = event.currentTarget.querySelector<HTMLElement>("#col");
                  setEditing({tabID: tab.id, caret: column ? caretFromClick(tab.document, column, event.clientX, event.clientY) : undefined});
                }}><ScriptView key={tab.id} document={tab.document} session={session}
                  onWordTap={mode === "rehearse" ? index => controller.current?.jump(index) : undefined} /></div>
              : <div className="col" id="col"><span className="caret" aria-hidden="true"/><p className="empty-note">This tab is empty.</p></div>}
        </article>
        {sheet?.kind === "takes" && <TakesSheet scriptID={sheet.scriptID} demo={backend.demoMode} open={sheet.open} onClose={closeSheet} returnTo={sheet.returnTo}
          onOpenTake={takeID => { closeSheet(); setReport({scriptID: sheet.scriptID, takeID, demo: backend.demoMode, open: true, fromTakes: true}); }} />}
        {sheet?.kind === "drill" && tab?.document && tab.script && <DrillSheet key={`${sheet.scriptID}${sheet.pick ? `:${sheet.pick.lowerBound}-${sheet.pick.upperBound}` : ""}`} script={tab.script} document={tab.document} pick={sheet.pick}
          demo={backend.demoMode} open={sheet.open} onClose={closeSheet}
          onStart={async (range, passes) => {
            const result = await createDrill(backend, sheet.scriptID, range, passes);
            if (!result.ok) return result.error.message.text;
            nextDrill.current = {tabID: sheet.scriptID, controller: result.value};
            closeSheet();
            controller.current?.rehearse();
            return undefined;
          }} />}
        {sheet?.kind === "judge" && <JudgeSheet key={sheet.scriptID} scriptID={sheet.scriptID} open={sheet.open} onClose={closeSheet}
          onShowSentence={sentence => {
            const document = tabs.find(t => t.id === sheet.scriptID)?.document;
            const range = document?.sentences[sentence.index]?.tokenRange;
            const column = window.document.querySelector<HTMLElement>("#script .script-read #col");
            if (document && range && column) showSentence(document, column, range, !appearanceData().getSnapshot().calmMotion);
          }} />}
        {sheet?.kind === "options" && <ScriptOptionsSheet key={sheet.scriptID} scriptID={sheet.scriptID} open={sheet.open} onClose={closeSheet}
          sample={previewLine(tabs.find(t => t.id === sheet.scriptID)?.document)} />}
        {report && <ToastBridge push={notice => controller.current?.toast(notice.message, notice.action && {label: notice.action.label, run: notice.action.onClick})}><ReportSheet key={report.takeID} scriptID={report.scriptID} takeID={report.takeID} demo={report.demo} open={report.open} reaction={report.reaction} returnFocus={!sheet?.open}
          onClose={() => {
            if (!report.fromTakes) { closeReport(); return; }
            flushSync(() => { closeReport(); setSheet({kind: "takes", scriptID: report.scriptID, open: true, returnTo: report.takeID}); });
          }}
          onShowSentence={position => {
            closeReport();
            const document = tabs.find(t => t.id === report.scriptID)?.document;
            const column = window.document.querySelector<HTMLElement>("#script .script-read #col");
            if (document && column) showSentence(document, column, position.tokenRange, !appearanceData().getSnapshot().calmMotion);
          }}
          onRehearseAgain={mode => {
            closeReport();
            if (TakeMode.isBlackout(mode)) { controller.current?.blackout(); return; }
            if (mode.kind !== "drill") { controller.current?.rehearse(); return; }
            // The same part, asking for the same clean runs in a row; if the script has changed so that part is gone,
            // Drill a part opens instead, to choose again.
            const document = tabs.find(t => t.id === report.scriptID)?.document;
            const range = document && drillRanges(document).find(r => r.tokens.lowerBound === mode.tokens.lowerBound && r.tokens.upperBound === mode.tokens.upperBound);
            if (!range) { setSheet({kind: "drill", scriptID: report.scriptID, open: true, pick: mode.tokens}); return; }
            void createDrill(backend, report.scriptID, range, mode.cleanPassesNeeded).then(result => {
              if (!result.ok) { controller.current?.toast(result.error.message.text); return; }
              nextDrill.current = {tabID: report.scriptID, controller: result.value};
              controller.current?.rehearse();
            });
          }} /></ToastBridge>}
      </main>
      <Coach panel={coachPanel} layout={layout} />
      <Menus email={account.email} blank={!tab?.document} />
    </div>
    <p className="sr-only" id="announce" inert={!!blackout} role="status" aria-live="polite"></p>
{earlier.length > 0 && <div className="toast-earlier-stack" inert={!!blackout}>{earlier.map(notice => <div key={notice.id} className="toast glass glass--dense toast-earlier" role="status">{notice.text}{notice.actions.map(action => <button key={action.label} type="button" className="toast-action" onClick={() => { dropEarlier(notice.id); action.run(); }}>{action.label}</button>)}
  <IconButton label="Dismiss notification" variant="quiet" size="small" className="toast-dismiss" icon={<svg className="icon" viewBox="0 0 20 20"><path d="m5 5 10 10M15 5 5 15"/></svg>} onClick={() => dropEarlier(notice.id)}/></div>)}</div>}
<div className="toast glass glass--dense" id="toast" inert={!!blackout} role="status" data-liquid="" data-liquid-bezel="16" data-liquid-strength="16" data-liquid-frost="6" hidden>{toast.text}{toast.actions.map(action => <button key={action.label} type="button" className="toast-action" onClick={() => { setToast(t => ({text: t.text, actions: []})); action.run(); }}>{action.label}</button>)}
  <IconButton label="Dismiss notification" variant="quiet" size="small" className="toast-dismiss" icon={<svg className="icon" viewBox="0 0 20 20"><path d="m5 5 10 10M15 5 5 15"/></svg>}/></div>

    {blackout && <Blackout session={blackout} onFinish={() => { blackoutTake.current = saveBlackout(blackout); }}
      onExit={() => {
        controller.current?.leaveBlackout();
        // Left with no outcome (during the dim, before a word): thrown away with a word, as when left later.
        const saving = blackoutTake.current ?? (thrownAway.current.has(blackout.takeID) ? undefined : saveBlackout(blackout));
        blackoutTake.current = undefined;
        // No take to report: Blackout hands focus back to what opened it; if that was nothing (Safari never focuses a
        // tapped button), focus goes to the Blackout button rather than the page.
        void saving?.then(id => {
          if (id) view.current.showReport(id);
          else if (!document.activeElement || document.activeElement === document.body) document.querySelector<HTMLElement>("#blackout")?.focus({ preventScroll: true });
        });
      }} onRecoverStart={() => controller.current?.recoverBlackout()}
      onStartOver={() => void startBlackoutOver(blackout)}
      onAllowSpeech={() => backend.setSpeechConsent("allowed")} onDenySpeech={() => backend.setSpeechConsent("onDeviceOnly")} />}
  </>;
}
