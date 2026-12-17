import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ComponentType, type RefObject } from "react";
import { flushSync } from "react-dom";
import { BackendProvider, useBackend } from "./backend/BackendContext.tsx";
import { BootError, BootLoading, NotFound } from "./boot/Boot.tsx";
import { UpdateNotice } from "./boot/UpdateNotice.tsx";
import { Button } from "./components/Button.tsx";
import { useDocumentActions, useDocumentList, useDocumentRoute } from "./data/documents.ts";
import { Home } from "./home/Home.tsx";
import { settingsScreen, useLazyModule, workspaceScreen } from "./lazyModules.ts";
import { initialTabs } from "./workspace/demoSpeech.ts";
import type { DocumentActions } from "./data/documents.ts";
import { messageForError } from "./data/messages.ts";
import { isSettingsHash } from "./settings/navigation.ts";
import { transitionRoute, type RouteMotion } from "./motion/routeTransition.ts";
import { frame } from "./motion/frame.ts";

/** Developer pages, on the dev server only (a release leaves them out); they need no library. */
const page = <K extends string>(load: () => Promise<Record<K, ComponentType>>, name: K) => lazy(async () => ({ default: (await load())[name] }));
const galleries: Record<string, ComponentType> = import.meta.env.DEV ? {
  "#/components": page(() => import("./components/Preview.tsx"), "ComponentsPreview"),
  "#/icons": page(() => import("./icons/Preview.tsx"), "IconsPreview"),
  "#/tokens": page(() => import("./screens/TokensGallery.tsx"), "TokensGallery"),
  "#/glass": page(() => import("./screens/GlassGallery.tsx"), "GlassGallery"),
} : {};

const goHome = () => { window.location.hash = "#/home"; };
const documentOf = (hash: string) => /^#\/doc\/([^/]+)/.exec(hash)?.[1];

/** How the screen should change when the route goes from `from` to `to`, judged by what is on screen now. */
function routeMotion(from: string, to: string): RouteMotion | undefined {
  if (isSettingsHash(from) || isSettingsHash(to) || document.querySelector(".settings-desk")) return undefined;
  const leaving = documentOf(from), going = documentOf(to);
  const onHome = !!document.querySelector(".home-screen"), inSpeech = !!document.querySelector("#app");
  if (onHome && going) return "open";
  if (inSpeech && leaving && to === "#/home") return "close";
  if (inSpeech && leaving && going && leaving !== going) return "fade";
  return undefined;
}

/** The route on screen. A change between Home and a speech is drawn as a transition; everything else lands at once.
 * Also remembers what had focus when Settings was opened, for when it closes. */
function useRoute(opener: RefObject<Element | null>) {
  const [hash, setHash] = useState(() => window.location.hash);
  const shown = useRef(hash);
  useEffect(() => {
    const change = () => {
      const next = window.location.hash, previous = shown.current;
      if (next === previous) return;
      // The next screen's code must be here before the swap, which happens synchronously inside the transition.
      const screen = documentOf(next) ? workspaceScreen : isSettingsHash(next) ? settingsScreen : undefined;
      if (screen && !screen.state().module) { void screen.load().then(change, () => { shown.current = next; setHash(next); }); return; }
      shown.current = next;
      if (isSettingsHash(next) && !isSettingsHash(previous)) opener.current = document.activeElement;
      const motion = routeMotion(previous, next);
      if (!motion) { setHash(next); return; }
      const leaving = documentOf(previous);
      // A transition skipped by a newer one still runs its update, possibly after the newer one's: apply the latest route.
      transitionRoute(motion, () => flushSync(() => setHash(shown.current)),
        () => leaving ? document.querySelector<HTMLElement>(`.home-documents > li[data-id="${CSS.escape(leaving)}"] .home-document`) : undefined);
    };
    window.addEventListener("hashchange", change);
    change();
    return () => window.removeEventListener("hashchange", change);
  }, [opener]);
  return hash;
}

export function App() {
  const opener = useRef<Element | null>(null);
  const hash = useRoute(opener);
  const Gallery = galleries[hash];
  if (Gallery) return <Suspense><Gallery /></Suspense>;
  return <>
    <BackendProvider renderLoading={() => <BootLoading />} renderError={(error, retry) => <BootError error={error} retry={retry} />}>
      <Routes hash={hash} opener={opener} />
    </BackendProvider>
    <UpdateNotice />
  </>;
}

/** The demo library's speech: the workspace fixtures as a real document, so the stage demo and the walk see three tabs. */
async function seedDemoDocument(actions: DocumentActions): Promise<{ error?: unknown }> {
  const [first, ...rest] = initialTabs();
  if (!first?.script) return {};
  const created = await actions.createDocument({ kind: "text", title: "Science fair pitch", tabTitle: first.name, body: first.script.body, language: "en" });
  if (!created.ok) return { error: created.error };
  for (const tab of rest) if (tab.script) await actions.addTab(created.value.id, { title: tab.name, body: tab.script.body, language: "en" });
  return {};
}

/** ?demo: rehearsals use replayed speech instead of the microphone, and an empty library gets the demo speech. */
const demoRequested = typeof location !== "undefined" && new URLSearchParams(location.search).has("demo");

/** Settings slides in over the screen it was opened from, which stays as it was underneath (inert) and is there,
 * unchanged, when Settings slides away. Opened from a link, Settings has nothing under it. */
function Routes({ hash, opener }: { hash: string; opener: RefObject<Element | null> }) {
  const backend = useBackend();
  useEffect(() => { if (demoRequested) backend.setDemoMode(true); }, [backend]);
  const inSettings = isSettingsHash(hash);
  const [under, setUnder] = useState(inSettings ? undefined : hash);
  if (!inSettings && hash !== under) setUnder(hash);
  const [layer, setLayer] = useState(inSettings);
  if (inSettings && !layer) setLayer(true);
  // What draws under Settings stops while it is inert; it starts again as Settings leaves.
  useLayoutEffect(() => { if (!inSettings) frame.invalidate(); }, [inSettings]);
  return <>
    {under !== undefined && <div className="route-under" inert={inSettings}><Route hash={under} /></div>}
    {layer && <SettingsLayer open={inSettings} over={under !== undefined} opener={opener} onClosed={() => setLayer(false)} />}
  </>;
}

function SettingsLayer(props: { open: boolean; over: boolean; opener: RefObject<Element | null>; onClosed(): void }) {
  const { module, error, retry } = useLazyModule(settingsScreen);
  if (error) return <BootError error={error} retry={retry} />;
  return module ? <module.Settings {...props} /> : null;
}

function Route({ hash }: { hash: string }) {
  if (hash === "#/home") return <Home />;
  if (hash.startsWith("#/doc/")) return <DocumentRoute hash={hash} />;
  return <OpenFirst />;
}

/** No route: the first document the student arranged, or Home when there is none yet. */
function OpenFirst() {
  const { status, error, documents } = useDocumentList();
  const actions = useDocumentActions();
  const creating = useRef(false);
  const [seedError, setSeedError] = useState<{ error: unknown }>();
  const first = documents[0];
  const firstTab = first?.tabs[0];
  const wantsSample = demoRequested && status === "ready" && !error && documents.length === 0;
  useEffect(() => {
    if (first && firstTab) window.location.replace(`#/doc/${first.id}/${firstTab.script.id}`);
  }, [first, firstTab]);
  useEffect(() => {
    if (!wantsSample || creating.current) return;
    creating.current = true;
    // The first effect opens the document as soon as it exists; the remaining tabs arrive after. Navigating again
    // when seeding ends would pull the student back from wherever they went meanwhile.
    void seedDemoDocument(actions).then(({ error }) => { if (error) setSeedError({ error }); });
  }, [wantsSample, actions]);
  if (error) return <BootError error={error} retry={() => window.location.reload()} />;
  if (seedError) {
    const message = messageForError(seedError.error);
    return <NotFound title="The demo speech couldn't be made" text={[message.text, message.fix].filter(Boolean).join(" ")}
      actions={<><Button variant="primary" onClick={() => window.location.reload()}>Try again</Button><Button onClick={goHome}>Go to your speeches</Button></>} />;
  }
  if (status !== "ready" || first || wantsSample) return <BootLoading what="Opening your speech…" />;
  return <Home />;
}

function DocumentRoute({ hash }: { hash: string }) {
  const route = useDocumentRoute(hash);
  const actions = useDocumentActions();
  const workspace = useLazyModule(workspaceScreen);
  const canonical = route.kind === "live" ? route.canonicalHash : undefined;
  useEffect(() => { if (canonical && canonical !== hash) window.location.replace(canonical); }, [canonical, hash]);
  const home = <Button onClick={goHome}>Go to your speeches</Button>;
  switch (route.kind) {
    case "live":
      if (workspace.error) return <BootError error={workspace.error} retry={workspace.retry} />;
      if (!workspace.module) return <BootLoading what="Opening your speech…" />;
      return <workspace.module.Workspace key={route.documentID} document={route.document} tab={route.tab} />;
    case "deleted": {
      const restore = route.reason === "document"
        ? () => void actions.restoreDocument(route.documentID)
        : () => void actions.restoreTab(route.scriptID);
      return <NotFound title={route.reason === "document" ? "This speech was deleted" : "This tab was deleted"}
        text="You can put it back as it was, or go back to your speeches."
        actions={<><Button variant="primary" onClick={restore}>Restore</Button>{home}</>} />;
    }
    case "unavailable":
      if (route.reason === "loading" || route.reason === "pendingData") return <BootLoading what="Opening your speech…" />;
      if (route.reason === "error") return <BootError error={route.error} retry={() => void actions.refresh()} />;
      if (route.reason === "recoveryRequired") return <NotFound title="This speech needs checking"
        text="Some of its tabs came from another device in a way the app couldn't sort out by itself. Open it from your speeches to recover it."
        actions={home} />;
      return <NotFound title="That speech isn't here" text="The link may be old, or the speech was removed on another device." actions={home} />;
  }
}
