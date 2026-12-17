import { useSyncExternalStore } from "react";
import { googleClientID } from "../data/account.ts";

export const sections = [
  { id: "appearance", label: "Appearance" },
  { id: "rehearsal", label: "Rehearsal" },
  { id: "ai", label: "AI" },
  { id: "new-scripts", label: "New speeches" },
  { id: "recordings", label: "Recordings" },
  { id: "account", label: googleClientID ? "Account and sync" : "Your data" },
] as const;
export type SectionID = typeof sections[number]["id"];

export const isSettingsHash = (hash: string) => hash === "#/settings" || hash.startsWith("#/settings/");
/** `#/settings/<section>` opens a section; `#/settings/<section>/<setting>` also brings one of its settings
 * (the element marked `data-setting="<setting>"`) into view, with focus on it. */
export function sectionFromHash(hash: string): SectionID | undefined {
  const id = /^#\/settings\/([a-z-]+)(?:\/[a-z-]+)?$/.exec(hash)?.[1];
  return sections.find(section => section.id === id)?.id;
}
export const settingFromHash = (hash: string): string | undefined => sectionFromHash(hash) && /^#\/settings\/[a-z-]+\/([a-z-]+)$/.exec(hash)?.[1];

// Settings is one history entry: switching sections replaces it, so Close and Back leave Settings
// for wherever the student came from. replaceState fires no hashchange, hence the extra event.
const sectionEvent = "dgn:settings-section";
export function showSection(id?: SectionID) {
  history.replaceState(history.state, "", id ? `#/settings/${id}` : "#/settings");
  window.dispatchEvent(new Event(sectionEvent));
}
function subscribeHash(listener: () => void) {
  window.addEventListener("hashchange", listener);
  window.addEventListener(sectionEvent, listener);
  return () => { window.removeEventListener("hashchange", listener); window.removeEventListener(sectionEvent, listener); };
}
export const useHash = () => useSyncExternalStore(subscribeHash, () => location.hash, () => "");

// Mark same-document entries when the screen module is loaded by the app.
const marker = "dgnSettingsPrevious";
function sameApp(a: URL, b: URL): boolean {
  return a.origin === b.origin && a.pathname === b.pathname;
}
if (typeof window !== "undefined") {
  if (isSettingsHash(location.hash) && history.state?.[marker] === undefined) {
    history.replaceState({ ...history.state, [marker]: false }, "");
  }
  window.addEventListener("hashchange", event => {
    const from = new URL(event.oldURL), to = new URL(event.newURL);
    if (isSettingsHash(to.hash) && !isSettingsHash(from.hash) && sameApp(from, to) && history.state?.[marker] === undefined) {
      history.replaceState({ ...history.state, [marker]: true }, "");
    }
  });
}
type NavigationHistory = { currentEntry: { index: number } | null; entries(): { url: string | null }[] };
export function closeSettings() {
  const navigation = (window as Window & { navigation?: NavigationHistory }).navigation;
  const current = navigation?.currentEntry;
  if (navigation && current) {
    const previous = navigation.entries()[current.index - 1]?.url;
    if (previous && sameApp(new URL(previous), new URL(location.href)) && !isSettingsHash(new URL(previous).hash)) { history.back(); return; }
  } else if (history.state?.[marker]) { history.back(); return; }
  location.hash = "#/";
}
