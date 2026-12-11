import { ThemeContrastError, type AppearanceData, type ContrastProblem, type Theme } from "../data/appearance.ts";
import { contrast, importTheme, ThemeFileError, type Palette } from "../theme/themes.ts";

/** A theme name no other theme uses: "My orange" becomes "My orange 2", then "My orange 3", within 40 characters. */
export function uniqueName(name: string, taken: readonly string[]): string {
  const names = new Set(taken.map(each => each.toLocaleLowerCase()));
  if (!names.has(name.toLocaleLowerCase())) return name;
  const base = name.replace(/ \d+$/, "");
  for (let n = 2; ; n++) {
    const suffix = " " + n, candidate = base.slice(0, 40 - suffix.length) + suffix;
    if (!names.has(candidate.toLocaleLowerCase())) return candidate;
  }
}


type ThemeStore = Pick<AppearanceData, "createTheme" | "getSnapshot">;
/** Adds a theme file as a new theme, renamed when its name is already in use. */
export function addThemeFile(data: ThemeStore, text: string): Theme {
  const file = importTheme(text, "import");
  return data.createTheme({ name: uniqueName(file.name, data.getSnapshot().themes.map(theme => theme.name)), light: file.light, dark: file.dark });
}

/** Text on the accent stays readable when the accent changes: the current colour if it still passes, else whichever
 * of the palette's own text, page and background reads best. */
export function accentInkFor(palette: Palette, accent: string): string {
  if (contrast(palette.accentInk, accent) >= 4.5) return palette.accentInk;
  return [palette.accentInk, palette.ink, palette.slab, palette.desk].reduce((best, next) => contrast(next, accent) > contrast(best, accent) ? next : best);
}

export function problemText(problem: ContrastProblem): string {
  const scheme = problem.scheme === "light" ? "Light" : "Dark";
  return `${scheme}: ${problem.what} is ${problem.ratio.toFixed(1)}:1, needs ${problem.minimum}:1`;
}
export function themeError(error: unknown): string {
  if (error instanceof ThemeContrastError) return error.problems.map(problemText).join(". ");
  if (error instanceof ThemeFileError) return error.message.startsWith("This file isn't") ? "That file isn't a theme. Choose one saved with Export in a theme's editor." : error.message;
  return "Couldn't complete that theme action.";
}
type UndoStore = Pick<AppearanceData, "exportTheme" | "deleteTheme" | "importTheme" | "getSnapshot" | "update">;
export function deleteWithUndo(data: UndoStore, theme: Theme): () => Theme {
  const { lightThemeID, darkThemeID, themes } = data.getSnapshot();
  // Undo puts it back in its place, not at the end.
  const at = themes.filter(each => each.custom).findIndex(each => each.id === theme.id);
  const exported = data.exportTheme(theme.id);
  data.deleteTheme(theme.id);
  return () => {
    const restored = data.importTheme(exported, at < 0 ? undefined : at);
    const selection: { lightThemeID?: string; darkThemeID?: string } = {};
    if (lightThemeID === theme.id) selection.lightThemeID = restored.id;
    if (darkThemeID === theme.id) selection.darkThemeID = restored.id;
    if (Object.keys(selection).length) data.update(selection);
    return restored;
  };
}
type Toast = (notice: { message: string; action?: { label: string; onClick(): void } }) => void;
/** Deletes a custom theme with Undo. Its card goes, so focus moves to the theme now in use. */
export function removeTheme(data: UndoStore, theme: Theme, toast: Toast, name: string): void {
  try {
    const undo = deleteWithUndo(data, theme);
    toast({ message: `Deleted “${name}”`, action: { label: "Undo", onClick: () => {
      try {
        // The theme's card is back: it takes focus, rather than whatever the notice leaves (the page, in Safari).
        const restored = undo();
        requestAnimationFrame(() => document.querySelector<HTMLElement>(`.settings-theme-select[data-theme-id="${CSS.escape(restored.id)}"]`)?.focus());
      } catch (error) { toast({ message: themeError(error) }); }
    } } });
    const after = data.getSnapshot();
    const selected = after.resolvedScheme === "light" ? after.lightThemeID : after.darkThemeID;
    document.querySelector<HTMLElement>(`.settings-theme-select[data-theme-id="${CSS.escape(selected)}"]`)?.focus();
  } catch (error) { toast({ message: themeError(error) }); }
}
export function downloadTheme(data: AppearanceData, theme: Theme): void {
  const url = URL.createObjectURL(new Blob([data.exportTheme(theme.id)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `${theme.name}.theme.json`;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
