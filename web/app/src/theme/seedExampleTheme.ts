import { appearanceData, type AppearanceData } from "../data/appearance.ts";
import { exampleTheme } from "./themes.ts";

export const exampleSeededKey = "dgn.themes.exampleSeeded";
type Flags = Pick<Storage, "getItem" | "setItem">;

function deviceStorage(): Flags | undefined {
  try { return window.localStorage; } catch { return undefined; }
}

/** Adds the example custom theme (Sage) once per device. Deleting it is final: the flag, not the theme, says it was seeded.
 * Without working storage nothing is seeded, so a private window doesn't collect a copy on every visit. */
export function seedExampleTheme(data: Pick<AppearanceData, "getSnapshot" | "createTheme"> = appearanceData(),
  storage: Flags | undefined = deviceStorage()): void {
  if (!storage) return;
  try {
    if (storage.getItem(exampleSeededKey)) return;
    storage.setItem(exampleSeededKey, "1");
  } catch { return; }
  if (data.getSnapshot().themes.some(t => t.custom && t.name === exampleTheme.name)) return;
  data.createTheme({ name: exampleTheme.name, light: exampleTheme.light, dark: exampleTheme.dark });
}
