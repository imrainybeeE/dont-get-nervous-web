import type { CSSProperties, KeyboardEvent } from "react";
import type { SchemeChoice } from "../data/appearance.ts";
import { themeStyle, type Palette, type Scheme, type Theme } from "../theme/themes.ts";

/** The workspace in small: the sidebar, a page with said words, the current word and words still to come, the toolbar's
 * accent button, and the coach. */
export function WorkspaceMiniature({ palette, scheme }: { palette: Palette; scheme: Scheme }) {
  return <div className="settings-miniature" data-preview-scheme={scheme} style={themeStyle(palette) as CSSProperties} aria-hidden="true">
    <div className="settings-mini-side"><i/><i/><i/></div>
    <div className="settings-mini-page"><i/><span className="settings-mini-line"><i/><b/></span><i/></div>
    <div className="settings-mini-toolbar"><b/></div>
    <div className="settings-mini-coach"><i/><i/></div>
  </div>;
}

export function radioArrow(event: KeyboardEvent<HTMLButtonElement>, index: number, count: number, move: (index: number) => void) {
  const direction = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 :
    event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
  if (!direction) return;
  event.preventDefault();
  move((index + direction + count) % count);
}

const choices = ["system", "light", "dark"] as const;
export function SchemeCards({ themes, value, onChange }: { themes: Record<Scheme, Theme>; value: SchemeChoice; onChange: (value: SchemeChoice) => void }) {
  return <div className="settings-scheme-cards" role="radiogroup" aria-label="Colour scheme">
    {choices.map((scheme, index) => <button key={scheme} type="button" className="settings-scheme-card" role="radio"
      aria-checked={value === scheme} tabIndex={value === scheme ? 0 : -1} onClick={() => onChange(scheme)}
      onKeyDown={event => radioArrow(event, index, choices.length, next => {
        const choice = choices[next];
        if (!choice) return;
        const buttons = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]');
        onChange(choice);
        buttons?.[next]?.focus();
      })}>
      <div className="settings-preview" aria-hidden="true">
        {scheme === "system" ? <><WorkspaceMiniature palette={themes.light.light} scheme="light"/><WorkspaceMiniature palette={themes.dark.dark} scheme="dark"/></> :
          <WorkspaceMiniature palette={themes[scheme][scheme]} scheme={scheme}/>}
      </div>
      <span>{scheme === "system" ? "System" : scheme === "light" ? "Light" : "Dark"}</span>
    </button>)}
  </div>;
}
