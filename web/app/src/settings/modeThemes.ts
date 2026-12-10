import type { AppearanceData, AppearanceSnapshot } from "../data/appearance.ts";
import type { Scheme, Theme } from "../theme/themes.ts";

type Selection = Pick<AppearanceSnapshot, "themes" | "lightThemeID" | "darkThemeID">;
// The store keeps both IDs pointing at existing themes.
export function modeThemes({ themes, lightThemeID, darkThemeID }: Selection): Record<Scheme, Theme> {
  const find = (id: string) => themes.find(theme => theme.id === id)!;
  return { light: find(lightThemeID), dark: find(darkThemeID) };
}
export function selectTheme(data: Pick<AppearanceData, "update">, id: string, scheme?: Scheme) {
  data.update(scheme === "light" ? { lightThemeID: id } : scheme === "dark" ? { darkThemeID: id } : { lightThemeID: id, darkThemeID: id });
}
