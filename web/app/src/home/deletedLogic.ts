import type { DeletedTabView, DocumentView, MigrationRecoveryEntry } from "../data/documents.ts";

export function dayInWords(date: Date | undefined, now = new Date()): string | undefined {
  if (!date) return undefined;
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(now) - day(date)) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
}

/** Tabs deleted with their document come back with it, so only lone tabs are listed. */
export const loneTabs = (tabs: readonly DeletedTabView[]) => tabs.filter(tab => !tab.parentDeleted);

export function tabSource(tab: DeletedTabView, documents: readonly DocumentView[]): string {
  const parent = documents.find(document => document.id === tab.documentID);
  return parent ? `From ${parent.title}` : "From a speech that's gone";
}

/** Only entries that name one tab can be fixed here: the tab moves into a new document of its own. */
export function recoveryTab(entry: MigrationRecoveryEntry): string | undefined {
  const evidence = entry.evidence as { scriptID?: unknown } | null;
  return entry.reason !== "pendingScript" && typeof evidence?.scriptID === "string" ? evidence.scriptID : undefined;
}

export function recoveryText(entry: MigrationRecoveryEntry): string {
  switch (entry.reason) {
    case "pendingScript": return "A tab is still arriving from another device. It appears once that device syncs.";
    case "lateLegacyCollision": return "A tab turned up in two speeches.";
    default: return "Changes from two devices didn't fit together. Your speeches are kept safe while they're sorted out.";
  }
}

export const deletedCount = (documents: readonly unknown[], tabs: readonly DeletedTabView[]) => documents.length + loneTabs(tabs).length;
