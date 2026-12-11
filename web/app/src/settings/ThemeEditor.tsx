import { useRef, useState, type RefObject } from "react";
import { Button } from "../components/Button.tsx";
import { Dialog } from "../components/Dialog.tsx";
import { ModalSheet } from "../components/ModalSheet.tsx";
import { TextField } from "../components/TextField.tsx";
import { useToast } from "../components/Toast.tsx";
import { copyName, useAppearance, useAppearanceActions, type ThemeDraft } from "../data/appearance.ts";
import { colorRoles, type ColorRole, type Scheme, type Theme } from "../theme/themes.ts";
import { WorkspaceMiniature } from "./SchemeCards.tsx";
import { accentInkFor, downloadTheme, problemText, removeTheme, themeError } from "./actions.ts";
import { selectTheme } from "./modeThemes.ts";
import { noticeName } from "../data/shortTitle.ts";

const labels: Record<ColorRole, string> = {
  desk: "Background", slab: "Page", ink: "Text", ink2: "Secondary text", ink3: "Quiet text",
  accent: "Accent", accentInk: "Text on accent", controlEdge: "Control edges",
  said: "Said words", live: "Current word", wrong: "Wrong word", skipped: "Skipped word", cue: "Cues",
};
/** The few colours that make a theme its own: the shell, the plastic, and the word being said. */
const leading: readonly ColorRole[] = ["desk", "accent", "live"];
const schemes = ["light", "dark"] as const;
const schemeName = (scheme: Scheme) => scheme === "light" ? "Light" : "Dark";
function colorValue(value: string) {
  const hex = value.trim();
  return hex.length === 4 ? "#" + [...hex.slice(1)].map(c => c + c).join("") : hex;
}

function ColorRow({ scheme, role, value, onChange }: { scheme: Scheme; role: ColorRole; value: string; onChange: (value: string) => void }) {
  return <label className="settings-color-row">
    <span>{labels[role]}</span>
    <input type="color" aria-label={`${schemeName(scheme)} ${labels[role]}`} value={colorValue(value)} onChange={event => onChange(event.target.value)}/>
  </label>;
}

export function ThemeEditor({ source, edit, onClose, opener }: {
  source: Theme; edit: boolean; onClose: () => void; opener: RefObject<HTMLElement | null>;
}) {
  const data = useAppearanceActions();
  const { themes } = useAppearance();
  const toast = useToast();
  const [open, setOpen] = useState(true);
  const deleting = useRef(false);
  /** A new theme's card is added at the end of the grid, maybe off-screen: closing goes there, not back to Create theme. */
  const created = useRef<string | undefined>(undefined);
  const [draft, setDraft] = useState<ThemeDraft>(() => ({
    name: edit ? source.name : copyName(source.name, themes.map(theme => theme.name)),
    light: { ...source.light }, dark: { ...source.dark },
  }));
  const [asking, setAsking] = useState(false);
  const initial = useRef(draft);
  // Closing with changes asks first, as New speech does: a theme is work the student made.
  const requestClose = () => { if (JSON.stringify(draft) === JSON.stringify(initial.current)) setOpen(false); else setAsking(true); };
  const problems = data.checkTheme(draft);
  const allColours = useRef<HTMLDetailsElement>(null);
  const showColour = (scheme: Scheme, role: ColorRole) => {
    if (allColours.current && !leading.includes(role)) allColours.current.open = true;
    const picker = allColours.current?.parentElement?.querySelector<HTMLInputElement>(`input[aria-label="${schemeName(scheme)} ${labels[role]}"]`);
    picker?.scrollIntoView({ block: "center" });
    picker?.focus({ preventScroll: true });
  };
  const valid = !!draft.name.trim() && draft.name.length <= 40 && !problems.length;
  const save = () => {
    if (!valid) return;
    try {
      const result = edit ? data.editTheme(source.id, draft) : data.createTheme(draft);
      selectTheme(data, result.id);
      if (!edit) created.current = result.id;
      setOpen(false);
    } catch (error) { toast({ message: themeError(error) }); }
  };
  const change = (scheme: Scheme, role: ColorRole, value: string) => setDraft(previous => {
    const palette = { ...previous[scheme], [role]: value };
    if (role === "accent") palette.accentInk = accentInkFor(previous[scheme], value);
    return { ...previous, [scheme]: palette };
  });
  // Deleted once the sheet has gone, with Undo; focus moves to the theme now in use, since the card that opened the sheet is gone.
  const remove = () => removeTheme(data, source, toast, noticeName(source.name));
  const title = edit ? `Edit ${source.name}` : "New theme";
  const footer = <div className="settings-editor-footer">
    {edit && <>
      <Button variant="quiet" onClick={() => { try { downloadTheme(data, source); } catch (error) { toast({ message: themeError(error) }); } }}>Export</Button>
      <Button variant="quiet" onClick={() => { deleting.current = true; setOpen(false); }}>Delete</Button>
    </>}
    <p aria-live="polite">{problems.length ? `${problems.length === 1 ? "One colour pair is" : `${problems.length} colour pairs are`} too hard to read.` : ""}</p>
    <Button variant="quiet" onClick={requestClose}>Cancel</Button>
    <Button variant="primary" disabled={!valid} onClick={save}>Save</Button>
  </div>;
  return <ModalSheet open={open} labelledBy="theme-editor-heading" onRequestClose={requestClose} footer={footer}
    onClosed={() => {
      const card = created.current && document.querySelector<HTMLElement>(`.settings-theme-select[data-theme-id="${CSS.escape(created.current)}"]`);
      if (deleting.current) remove();
      else if (card) { card.scrollIntoView({ block: "nearest" }); card.focus({ preventScroll: true }); }
      else opener.current?.focus({ preventScroll: true });
      onClose();
    }}>
    <div className="settings-editor">
      <h2 id="theme-editor-heading">{title}</h2>
      {/* A longer name is kept and said, not silently cut: a paste may hold the words that matter at its end. */}
      <TextField label="Name" value={draft.name} required data-autofocus="select" autoComplete="off" initiallyTouched
        error={draft.name.length > 40 ? `${draft.name.length} characters. Use 40 or fewer.` : undefined}
        help={draft.name.length >= 30 && draft.name.length <= 40 ? `${draft.name.length} of 40 characters` : undefined}
        onChange={event => setDraft(previous => ({ ...previous, name: event.target.value }))}
        onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); save(); } }}/>
      <div className="settings-editor-schemes">
        {schemes.map(scheme => <fieldset key={scheme} className="settings-editor-scheme">
          <legend>{schemeName(scheme)}</legend>
          <div className="settings-preview"><WorkspaceMiniature palette={draft[scheme]} scheme={scheme}/></div>
          {leading.map(role => <ColorRow key={role} scheme={scheme} role={role} value={draft[scheme][role]} onChange={value => change(scheme, role, value)}/>)}
        </fieldset>)}
      </div>
      <details ref={allColours} className="settings-all-colours">
        <summary>All colours</summary>
        <div className="settings-editor-schemes">
          {schemes.map(scheme => <fieldset key={scheme} className="settings-colors">
            <legend>{schemeName(scheme)}</legend>
            {colorRoles.filter(role => !leading.includes(role)).map(role =>
              <ColorRow key={role} scheme={scheme} role={role} value={draft[scheme][role]} onChange={value => change(scheme, role, value)}/>)}
          </fieldset>)}
        </div>
      </details>
      {/* Each problem leads to its colour, which may be inside the closed "All colours". */}
      {!!problems.length && <ul className="settings-contrast">{problems.map((problem, index) => <li key={index}>{problemText(problem)}
        <button type="button" className="settings-contrast-show" onClick={() => showColour(problem.scheme, problem.text)}>Change {labels[problem.text]}</button></li>)}</ul>}
    </div>
    <Dialog open={asking} onClose={() => setAsking(false)} title={edit ? "Discard your changes?" : "Discard this theme?"}
      actions={[{ label: "Discard", variant: "primary", onClick: () => { setAsking(false); setOpen(false); } }]}>
      <p data-destructive="">{edit ? `Your changes to “${source.name}” will be lost.` : "The theme you've made so far will be lost."}</p>
    </Dialog>
  </ModalSheet>;
}
