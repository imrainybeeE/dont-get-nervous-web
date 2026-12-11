import { useRef, useState, type KeyboardEvent } from "react";
import { Button } from "../components/Button.tsx";
import { IconButton } from "../components/IconButton.tsx";
import { useToast } from "../components/Toast.tsx";
import { useAppearance, useAppearanceActions, type Theme } from "../data/appearance.ts";
import { DeleteIcon, ExportIcon, PencilIcon, SheetUnderIcon } from "../icons/Icons.tsx";
import { addThemeFile, downloadTheme, removeTheme, themeError } from "./actions.ts";
import { Orb } from "./Orb.tsx";
import { radioArrow } from "./SchemeCards.tsx";
import { selectTheme } from "./modeThemes.ts";
import type { Scheme } from "../theme/themes.ts";
import { CopyName } from "../components/CopyName.tsx";
import { noticeName } from "../data/shortTitle.ts";

/** A numbered copy keeps its number in view when the name is too long for the card ("My orange… 2"). */
export function ThemeGrid({ onEdit }: { onEdit: (theme: Theme | undefined, opener: HTMLElement) => void }) {
  const state = useAppearance();
  const { themes, lightThemeID, darkThemeID } = state;
  const data = useAppearanceActions();
  const toast = useToast();
  const file = useRef<HTMLInputElement>(null);
  const [addError, setAddError] = useState<string>();
  const grid = useRef<HTMLDivElement>(null);
  const focusCard = (index: number, scheme?: Scheme) => {
    const card = grid.current?.children[index];
    card?.querySelector<HTMLButtonElement>(scheme ? `[data-orb-scheme="${scheme}"]` : ".settings-theme-select")?.focus();
  };
  const orbKeys = (event: KeyboardEvent<HTMLButtonElement>, index: number, scheme: Scheme) => {
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      focusCard(index, event.key === "ArrowLeft" ? "light" : "dark");
    } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      radioArrow(event, index, themes.length, next => focusCard(next, scheme));
    }
  };
  const attempt = (action: () => void) => {
    try { action(); } catch (error) { toast({ message: themeError(error) }); }
  };
  return <section aria-labelledby="settings-themes-heading" data-setting="themes">
    <div className="settings-section-header">
      <h2 id="settings-themes-heading">Themes</h2>
      <div className="settings-header-actions">
        <Button size="small" onClick={event => { setAddError(undefined); onEdit(undefined, event.currentTarget); }}>Create theme</Button>
        <Button size="small" onClick={() => { setAddError(undefined); file.current?.click(); }}>Add theme</Button>
        <input ref={file} type="file" accept=".json,application/json" hidden onChange={async event => {
          const input = event.currentTarget;
          const selected = input.files?.[0];
          input.value = "";
          if (!selected) return;
          try { addThemeFile(data, await selected.text()); setAddError(undefined); } catch (error) { setAddError(themeError(error)); }
        }}/>
      </div>
    </div>
    {/* Said by Add theme, as a wrong backup is said under Restore a backup. */}
    {addError && <p className="dgn-field-error settings-add-error" role="alert">{addError}</p>}
    {/* Anything done with a theme moves on from a failed Add theme. */}
    <div className="settings-theme-grid" role="group" aria-label="Theme" ref={grid} onClickCapture={() => setAddError(undefined)}
      onKeyDownCapture={event => { if (!["Tab", "Shift"].includes(event.key)) setAddError(undefined); }}>
      {themes.map((theme, index) => <div className="settings-theme-card" key={theme.id} data-custom={!!theme.custom}>
        {/* The whole card chooses the theme; the name and actions are drawn over it. */}
        <button type="button" className="settings-theme-select" aria-label={`Use ${theme.name} in both modes`} title={theme.name}
          aria-pressed={theme.id === lightThemeID && theme.id === darkThemeID} data-theme-id={theme.id}
          onClick={() => selectTheme(data, theme.id)}
          onKeyDown={event => radioArrow(event, index, themes.length, next => focusCard(next))}/>
        <div className="settings-orbs">
          <Orb palette={theme.light} scheme="light" name={theme.name} active={theme.id === lightThemeID}
            onSelect={() => selectTheme(data, theme.id, "light")} onKeyDown={event => orbKeys(event, index, "light")}/>
          <Orb palette={theme.dark} scheme="dark" name={theme.name} active={theme.id === darkThemeID}
            onSelect={() => selectTheme(data, theme.id, "dark")} onKeyDown={event => orbKeys(event, index, "dark")}/>
        </div>
        {/* A theme of the student's own has all four actions under its name, as in T3 Code; a built-in one only Duplicate, beside it. */}
        <div className="settings-theme-foot">
          <span className="settings-theme-name" aria-hidden="true"><CopyName name={theme.name} lines={2}/></span>
          <div className="settings-theme-actions">
            <IconButton label={`Duplicate ${theme.name}`} variant="quiet" size="small" icon={<SheetUnderIcon/>}
              onClick={() => attempt(() => {
                const copy = data.duplicateTheme(theme.id);
                toast({ message: `Made “${noticeName(copy.name)}”` });
              })}/>
            {theme.custom && <>
              <IconButton label={`Edit ${theme.name}`} variant="quiet" size="small" icon={<PencilIcon/>} onClick={event => onEdit(theme, event.currentTarget)}/>
              <IconButton label={`Export ${theme.name}`} variant="quiet" size="small" icon={<ExportIcon/>} onClick={() => attempt(() => downloadTheme(data, theme))}/>
              <IconButton label={`Delete ${theme.name}`} variant="quiet" size="small" icon={<DeleteIcon/>} onClick={() => removeTheme(data, theme, toast, noticeName(theme.name))}/>
            </>}
          </div>
        </div>
      </div>)}
    </div>
  </section>;
}
