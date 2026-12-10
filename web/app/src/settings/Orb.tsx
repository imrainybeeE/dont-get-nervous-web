import type { CSSProperties, KeyboardEvent } from "react";
import { MoonIcon, SunIcon } from "../icons/Icons.tsx";
import { themeStyle, type Palette, type Scheme } from "../theme/themes.ts";

export function Orb({ palette, scheme, active, name, onSelect, onKeyDown }: {
  palette: Palette; scheme: Scheme; active: boolean; name: string; onSelect: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
}) {
  return <button type="button" className="settings-orb-wrap" data-active={active} data-orb-scheme={scheme}
    aria-label={`Use ${name} in ${scheme} mode`} aria-pressed={active} onClick={onSelect} onKeyDown={onKeyDown}>
    <span className="settings-orb" style={themeStyle(palette) as CSSProperties} aria-hidden="true"><span className="settings-orb-inner"/></span>
    {active && <span className="settings-orb-badge">{scheme === "light" ? <SunIcon size={12}/> : <MoonIcon size={12}/>}</span>}
  </button>;
}
