import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Buddy, type BuddyHandle } from "../mascot/Buddy.tsx";
import { Button } from "../components/Button.tsx";
import { Logo } from "../components/Logo.tsx";
import { ToastProvider, useToast } from "../components/Toast.tsx";
import { documentSamples, useDocumentActions, useDocumentList, useRecentlyDeleted, useRecoveryEntries, type CreateDocumentInput } from "../data/documents.ts";
import { CloseIcon, PlusIcon } from "../icons/Icons.tsx";
import { ModalSheet } from "../components/ModalSheet.tsx";
import { useLiquidGlass } from "../glass/useLiquidGlass.ts";
import type { ScriptLanguage } from "../data/importing.ts";
import { Archived } from "./Archived.tsx";
import { DocumentCard } from "./DocumentCard.tsx";
import { RecentlyDeleted } from "./RecentlyDeleted.tsx";
import { deletedCount } from "./deletedLogic.ts";
import { messageForError } from "../data/messages.ts";
import { actionError, documentHash, firstRun, languageNames } from "./homeLogic.ts";
import { moveBy } from "./reorder.ts";
import { useCardEvidence } from "./useCardEvidence.ts";
import { AccountMenu } from "./AccountMenu.tsx";
import { boxIn, conceal, dock, reveal, undock, type Box } from "./coachFlight.ts";
import { installLogo } from "../shell/logo.ts";
import { motionPreferences } from "../motion/preferences.ts";
import { useGridReorder } from "./useGridReorder.ts";
import "../glass/tinted.css";
import "../workspace/workspace.css";
import "./home.css";
import { useKeepFocus } from "../components/keepFocus.ts";
import { homeCoachPanel, newDocumentSheet, preloadWhenIdle, useLazyModule } from "../lazyModules.ts";

const greetingKey = "dgn.home.greeted";
/** Where home.css gives the buddy a band above the speeches instead of its own column. */
const bandQuery = "(orientation: portrait), (max-width: 900px)";
const subscribeBand = (listener: () => void) => { const query = matchMedia(bandQuery); query.addEventListener("change", listener); return () => query.removeEventListener("change", listener); };
const useBand = () => useSyncExternalStore(subscribeBand, () => matchMedia(bandQuery).matches, () => false);

export function Home() {
  // The lead now owns the single app-root BackendProvider.
  return <ToastProvider><HomeScreen /></ToastProvider>;
}

function HomeScreen() {
  const { documents, status, error } = useDocumentList();
  const actions = useDocumentActions(), toast = useToast();
  const buddy = useRef<BuddyHandle>(null), sheetBuddy = useRef<BuddyHandle>(null), greeted = useRef(false), creating = useRef(false);
  const [busy, setBusy] = useState(false);
  const [addingSample, setAddingSample] = useState<ScriptLanguage>();
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(preloadWhenIdle, []);
  const [newDocument, setNewDocument] = useState(false);
  // The sheet is drawn from its first opening on, so Home's first screen builds none of it.
  const [newDocumentUsed, setNewDocumentUsed] = useState(false);
  if (newDocument && !newDocumentUsed) setNewDocumentUsed(true);
  const NewDocument = useLazyModule(newDocumentSheet, newDocumentUsed).module?.NewDocument;
  const [showDeleted, setShowDeleted] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const archived = useDocumentList({ includeArchived: true }).documents.filter(document => document.archived);
  const list = useRef<HTMLUListElement>(null);
  const ids = useMemo(() => documents.map(document => document.id), [documents]);
  const byID = useMemo(() => new Map(documents.map(document => [document.id, document])), [documents]);
  const saveOrder = async (order: string[]) => {
    try {
      const result = await actions.reorderDocuments(order);
      if (result.ok) return true;
      toast({ message: actionError(result.error) });
    } catch (error) { toast({ message: actionError(error) }); }
    return false;
  };
  const reorder = useGridReorder(list, ids, saveOrder);
  const deleted = useRecentlyDeleted();
  const recovery = useRecoveryEntries();
  const waiting = deletedCount(deleted.documents, deleted.tabs) + recovery.entries.length;
  const empty = firstRun(status, documents, error);
  const ready = status === "ready" && !error;
  const scripts = useMemo(() => documents.flatMap(document => document.tabs[0] ? [document.tabs[0].script] : []), [documents]);
  const evidence = useCardEvidence(scripts);
  const shown = documents.filter(document => !document.tabs[0] || evidence(document.tabs[0].script) !== undefined).length;
  // Cards wait for their evidence lines on first load, so none appears with its line missing.
  const [settled, setSettled] = useState(false);
  if (!settled && ready && shown === documents.length) setSettled(true);
  const loading = status === "loading" || (ready && !settled);
  // Tapping the buddy opens the coach: in its own column on a wide library, otherwise as a sheet.
  const [coachOpen, setCoachOpen] = useState(false);
  const band = useBand();
  const coachInColumn = coachOpen && !band && !empty;
  const coachSheet = coachOpen && !coachInColumn;
  const companion = useRef<HTMLDivElement>(null), slot = useRef<HTMLSpanElement>(null);
  const flight = useRef<{ from: Box; to: "dock" | "undock" }>(undefined), closing = useRef(false);
  const companionBuddy = () => companion.current?.querySelector<HTMLElement>(":scope > .home-buddy") ?? null;
  const HomeCoach = useLazyModule(homeCoachPanel, false).module?.HomeCoach;
  const openCoach = () => {
    // The coach's panel loads on first need (it is usually preloaded); the buddy flies once it can land in it.
    if (!homeCoachPanel.state().module) { void homeCoachPanel.load().then(openCoach, (error: unknown) => toast({ message: messageForError(error).text })); return; }
    const element = companionBuddy(), host = companion.current;
    if (element && host) flight.current = { from: boxIn(element, host), to: "dock" };
    buddy.current?.greet(); setCoachOpen(true);
  };
  const afterCoach = useRef<string>(undefined);
  const closeCoach = () => {
    const finish = () => { setCoachOpen(false); requestAnimationFrame(() => document.querySelector<HTMLElement>(".home-buddy")?.focus({ preventScroll: true })); };
    if (!coachInColumn) { finish(); return; }
    if (closing.current) return;
    closing.current = true;
    void conceal(companion.current?.querySelector(".home-coach-column")).then(() => {
      closing.current = false;
      const element = companionBuddy(), host = companion.current;
      if (element && host) flight.current = { from: boxIn(element, host), to: "undock" };
      finish();
    });
  };
  // The one buddy docks into the coach's header and back (coachFlight.ts); while docked it follows the header.
  useLayoutEffect(() => {
    const trip = flight.current; flight.current = undefined;
    const element = companionBuddy(), host = companion.current;
    if (!element || !host) return;
    if (!coachInColumn) {
      element.style.left = element.style.top = "";
      if (trip?.to === "undock") undock(element, host, trip.from, host.querySelector(".home-buddy-caption"));
      return;
    }
    if (!slot.current) return;
    dock(element, slot.current, host, trip?.to === "dock" ? trip.from : undefined);
    if (trip) reveal(host.querySelector(".home-coach-column")!);
    const follow = new ResizeObserver(() => { if (slot.current) dock(element, slot.current, host); });
    follow.observe(host);
    return () => follow.disconnect();
  }, [coachInColumn]);
  const sheetOpen = newDocument || showDeleted || showArchived || coachSheet;
  useLiquidGlass();
  // The logo opens to "don't get nervous!" as it does in the workspace (on Home a second press stays Home).
  const logo = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    const element = logo.current;
    if (!element) return;
    let reduced = false;
    const off = motionPreferences.subscribe(value => { reduced = value; });
    const control = installLogo({ logo: element, host: element, reduced: () => reduced });
    return () => { control.dispose(); off(); };
  }, []);
  useEffect(() => {
    if (!ready || greeted.current) return;
    const timer = window.setTimeout(() => {
      if (greeted.current) return;
      greeted.current = true;
      let deviceGreeted = false;
      try {
        deviceGreeted = !!localStorage.getItem(greetingKey);
        if (!deviceGreeted) localStorage.setItem(greetingKey, "1");
      } catch { /* Storage may be unavailable. */ }
      if (empty || !deviceGreeted) buddy.current?.greet();
    }, 400);
    return () => window.clearTimeout(timer);
  }, [ready, empty]);
  const create = async (input: CreateDocumentInput) => {
    if (creating.current) return;
    creating.current = true; setBusy(true); setAddingSample(input.kind === "sample" ? input.language : undefined);
    try {
      const result = await actions.createDocument(input);
      if (!result.ok) { toast({ message: actionError(result.error) }); return; }
      const hash = documentHash(result.value);
      // Open it only if the student is still on Home; someone who went elsewhere meanwhile stays there.
      if (hash && mounted.current) window.location.hash = hash;
    } catch (error) { toast({ message: actionError(error) }); }
    finally { creating.current = false; if (mounted.current) { setBusy(false); setAddingSample(undefined); } }
  };
  const startNewDocument = () => setNewDocument(true);
  const refresh = async () => {
    try {
      const result = await actions.refresh();
      if (!result.ok) toast({ message: actionError(result.error) });
    } catch (error) { toast({ message: actionError(error) }); }
  };
  // A card deleted or archived from its own menu takes focus with it; the card now in its place, else the one before
  // it, else New speech (on the empty Home once the last card has gone), takes focus instead. A leaving card's fading copy (useGridMotion) isn't one of them.
  const focusedCard = useRef(0);
  const keepFocus = useKeepFocus(true, () => {
    const cards = list.current?.querySelectorAll<HTMLElement>(".home-card-slot:not([data-leaving]) > .home-document");
    (cards?.[Math.min(focusedCard.current, cards.length - 1)] ?? document.querySelector<HTMLElement>(".home-new"))?.focus();
  });
  const newCard = <button type="button" className="home-new home-page" onClick={startNewDocument} disabled={busy}>
    <PlusIcon /><span>New speech</span>
  </button>;
  // Each list is offered once there is something in it (or it is open, so closing it doesn't lose the way back).
  const links = (waiting > 0 || showDeleted || archived.length > 0 || showArchived) && <div className="home-links">
    {(waiting > 0 || showDeleted) && <button type="button" className="home-deleted" onClick={() => setShowDeleted(true)}
      aria-label={waiting > 0 ? `Recently deleted, ${waiting === 1 ? "1 item" : `${waiting} items`}` : undefined}>
      Recently deleted{waiting > 0 && <span className="home-deleted-count">{waiting}</span>}
    </button>}
    {(archived.length > 0 || showArchived) && <button type="button" className="home-deleted" onClick={() => setShowArchived(true)}
      aria-label={archived.length > 0 ? `Archived, ${archived.length === 1 ? "1 speech" : `${archived.length} speeches`}` : undefined}>
      Archived{archived.length > 0 && <span className="home-deleted-count">{archived.length}</span>}
    </button>}
  </div>;
  return <main className="home-screen" data-sheet={sheetOpen || undefined}>
    <div className="home-column">
      <header className="home-header">
        <Logo ref={logo} />
        <AccountMenu />
      </header>
      {empty ? <section className="home-welcome" aria-labelledby="home-heading">
        <Buddy ref={buddy} className="home-buddy" label="Ask your coach" onActivate={openCoach} />
        <h1 id="home-heading" className="sr-only">Your speeches</h1>
        <p className="home-greeting">Hi! I'm your coach.</p>
        <p className="home-lede">Start a new speech, or try one of ours.</p>
        <div className="home-welcome-new">{newCard}</div>
        <div className="home-samples" role="group" aria-labelledby="home-samples-label">
          <span id="home-samples-label">Try a sample</span>
          <div>{documentSamples.map(sample => <Button key={sample.language} variant="secondary" size="small"
            busy={addingSample === sample.language} disabled={busy && addingSample !== sample.language}
            aria-label={`${languageNames[sample.language]} sample`}
            onClick={() => void create({ kind: "sample", language: sample.language })}>{languageNames[sample.language]}</Button>)}</div>
        </div>
        {links}
      </section> : <section className="home-library" aria-labelledby="home-heading">
        <div className="home-shelf">
          <h1 id="home-heading">Your speeches</h1>
          {status === "error" || error ? <div className="home-error"><p role="alert">Couldn't open your speeches.</p><Button onClick={() => void refresh()}>Try again</Button></div> :
            <ul ref={list} className="home-documents" aria-busy={loading || undefined}
              onFocus={event => { keepFocus.onFocus(); const slot = event.target.closest(".home-card-slot"); if (slot) focusedCard.current = [...event.currentTarget.querySelectorAll(".home-card-slot:not([data-leaving])")].indexOf(slot); }}
              onBlur={keepFocus.onBlur}>
              {loading ? [0, 1, 2].map(index => <li key={index} className="home-page home-placeholder" aria-hidden="true" />) : <>
                <li>{newCard}</li>
                {reorder.order.map((id, index) => {
                  const document = byID.get(id);
                  const line = document?.tabs[0] && evidence(document.tabs[0].script);
                  if (!document || (document.tabs[0] && line === undefined)) return null;
                  return <DocumentCard key={id} document={document} evidence={line} index={index} count={reorder.order.length}
                    dragging={reorder.draggingID === id} onArm={(card, event, touch, onStart) => reorder.arm(id, card, event, touch, onStart)}
                    onMove={by => void saveOrder(moveBy(reorder.order, id, by))} />;
                })}
              </>}
            </ul>}
          {status === "ready" && links}
        </div>
        <div ref={companion} className="home-companion" data-coach={coachInColumn || undefined}>
          <Buddy ref={buddy} className="home-buddy" label={coachInColumn ? "Coach" : "Ask your coach"}
            tabbable={!coachInColumn} onActivate={coachInColumn ? () => buddy.current?.poke() : openCoach} />
          {coachInColumn ? <section className="home-coach-column" aria-labelledby="home-coach-heading"
            onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); closeCoach(); } }}>
            <header className="home-coach-top">
              <span ref={slot} className="home-coach-buddy-slot" aria-hidden="true" />
              <h2 id="home-coach-heading">Coach</h2>
              <button type="button" className="glass round" aria-label="Close the coach" onClick={closeCoach}><CloseIcon/></button>
            </header>
            {HomeCoach && <HomeCoach onError={message => toast({ message })} />}
          </section> : <>
            {/* The buddy's own name says the same, so the caption is for the eye and the pointer only. */}
            <span className="home-buddy-caption" aria-hidden="true" onClick={openCoach}>Ask your coach</span>
          </>}
        </div>
      </section>}
    </div>
    {NewDocument && newDocumentUsed && <NewDocument open={newDocument} onClose={() => setNewDocument(false)} addingSample={addingSample}
      onSample={language => void create({ kind: "sample", language })}/>}
    {/* Settings opens once the sheet has gone, so the sheet handing focus back can't pull it out of Settings. */}
    <ModalSheet open={coachSheet} labelledBy="home-coach-sheet-heading" onRequestClose={closeCoach} className="home-coach-sheet"
      onClosed={() => { const next = afterCoach.current; afterCoach.current = undefined; if (next) window.location.hash = next; }}>
      <div className="home-coach-sheet-content">
        <header className="home-coach-top">
          {coachSheet && <Buddy ref={sheetBuddy} className="home-coach-buddy" label="Coach" tabbable={false} onActivate={() => sheetBuddy.current?.poke()} />}
          <h2 id="home-coach-sheet-heading">Coach</h2>
        </header>
        {coachSheet && HomeCoach && <HomeCoach onError={message => toast({ message })} onOpenSettings={hash => { afterCoach.current = hash; closeCoach(); }} />}
      </div>
    </ModalSheet>
    <RecentlyDeleted open={showDeleted} onClose={() => setShowDeleted(false)}/>
    <Archived open={showArchived} onClose={() => setShowArchived(false)} documents={archived}/>
  </main>;
}
