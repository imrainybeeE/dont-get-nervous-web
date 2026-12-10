import { useRef, useState } from "react";
import type { ReactNode } from "react";
import { Button } from "./Button.tsx";
import { IconButton } from "./IconButton.tsx";
import { Toggle } from "./Toggle.tsx";
import { Segmented } from "./Segmented.tsx";
import { Slider } from "./Slider.tsx";
import { TextField } from "./TextField.tsx";
import { TextArea } from "./TextArea.tsx";
import { Menu } from "./Menu.tsx";
import { Dialog } from "./Dialog.tsx";
import { ToastProvider, useToast } from "./Toast.tsx";
import { Tile } from "./Tile.tsx";
import "./Preview.css";

function Glyph({ kind }: { kind: "plus" | "file" | "text" | "mic" | "photo" | "close" }) {
  const paths = {
    plus: <path d="M12 5v14M5 12h14"/>,
    file: <><path d="M6 3h8l4 4v14H6zM14 3v5h4"/><path d="M9 12h6m-6 4h6"/></>,
    text: <><path d="M4 5h16M4 10h16M4 15h10M4 20h12"/></>,
    mic: <><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11v1a7 7 0 0 0 14 0v-1M12 19v3M8 22h8"/></>,
    photo: <><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8" cy="9" r="2"/><path d="m3 17 5-4 4 3 4-6 5 6"/></>,
    close: <path d="m6 6 12 12M18 6 6 18"/>,
  };
  return <svg viewBox="0 0 24 24" className="icon" aria-hidden="true">{paths[kind]}</svg>;
}

const options = [{ value: "verbatim", label: "Word for word" }, { value: "meaning", label: "Meaning" }];
const missing = (value: string) => value.trim() ? undefined : "Enter a title for your script.";
function Group({ title, children }: { title: string; children: ReactNode }) {
  return <section className="dgn-preview-group"><h3>{title}</h3>{children}</section>;
}
function Sample({ caption, children }: { caption: string; children: ReactNode }) {
  return <div className="dgn-preview-sample"><span>{caption}</span>{children}</div>;
}

function Gallery({ sheet }: { sheet: boolean }) {
  const [checked, setChecked] = useState(false);
  const [selected, setSelected] = useState("verbatim");
  const [value, setValue] = useState(3);
  const [dialog, setDialog] = useState(false);
  const dialogOpener = useRef<HTMLButtonElement>(null);
  const [lastAction, setLastAction] = useState("Choose an action to try it.");
  const push = useToast();
  const notice = () => push({ message: "Script archived.", action: { label: "Undo", onClick: () => {
    setLastAction("Script restored."); push({ message: "Script restored." });
  } } });
  const menuItems = [
    { id: "rename", label: "Rename", onSelect: () => setLastAction("Rename selected.") },
    { id: "archive", label: "Archive", onSelect: notice },
    { id: "download", label: "Download", onSelect: () => setLastAction("Download selected.") },
    { id: "delete", label: "Delete", disabled: true, onSelect: () => {} },
  ];
  return <article className={`dgn-preview-surface ${sheet ? "dgn-preview-slab" : "dgn-preview-desk"}`} aria-label={sheet ? "On the slab" : "On the desk"}>
    <header className="dgn-preview-surface-heading">
      <h2>{sheet ? "On the slab" : "On the desk"}</h2>
      <p>{sheet ? "Script slab" : "Workspace surface"}</p>
    </header>
    <Group title="Buttons">
      <div className="dgn-preview-variants">
        {(["primary", "secondary", "quiet"] as const).map(variant => <div className="dgn-preview-variant" key={variant}>
          <span>{variant === "primary" ? "Primary" : variant === "secondary" ? "Secondary" : "Quiet"}</span>
          <Button variant={variant}>{variant === "primary" ? "Rehearse" : variant === "secondary" ? "Library" : "Settings"}</Button>
        </div>)}
      </div>
      <div className="dgn-preview-grid">
        <Sample caption="Hover"><Button className="dgn-preview-hover">Library</Button></Sample>
        <Sample caption="Pressed"><Button className="dgn-preview-pressed">Library</Button></Sample>
        <Sample caption="Focus"><Button className="dgn-preview-focused">Library</Button></Sample>
        <Sample caption="Disabled"><Button disabled>Library</Button></Sample>
        <Sample caption="Busy"><Button variant="primary" busy>Save script</Button></Sample>
        <Sample caption="Long label"><Button>Rehearse the entire competition speech</Button></Sample>
      </div>
      <div className="dgn-preview-row"><Button size="small">Small</Button><Button>Medium</Button><Button size="large">Large</Button></div>
    </Group>
    <Group title="Icon buttons">
      <div className="dgn-preview-grid dgn-preview-icons">
        {["Default", "Hover", "Pressed", "Focused", "Disabled", "Busy"].map((state, i) => <Sample key={state} caption={state}>
          <IconButton label={state + " add script"} icon={<Glyph kind="plus"/>} disabled={i === 4} busy={i === 5}
            className={i === 1 ? "dgn-preview-hover" : i === 2 ? "dgn-preview-pressed" : i === 3 ? "dgn-preview-focused" : ""}/>
        </Sample>)}
      </div>
    </Group>
    <Group title="Switches and choices">
      <div className="dgn-preview-grid">
        <Sample caption="Interactive"><Toggle label="Show hints" checked={checked} onChange={setChecked}/></Sample>
        <Sample caption="Selected"><Toggle label="Keep audio" checked onChange={() => {}}/></Sample>
        <Sample caption="Disabled"><Toggle label="Keep audio" checked={false} disabled onChange={() => {}}/></Sample>
        <Sample caption="Keyboard focus"><Toggle label="Calm motion" checked={false} className="dgn-preview-focused" onChange={() => {}}/></Sample>
        <Sample caption="Hover"><Toggle label="Show outline" checked={false} className="dgn-preview-hover" onChange={() => {}}/></Sample>
        <Sample caption="Pressed"><Toggle label="Use hints" checked={false} className="dgn-preview-pressed" onChange={() => {}}/></Sample>
      </div>
      <Sample caption="Long label"><Toggle label="Keep recordings of every rehearsal" checked={false} onChange={() => {}}/></Sample>
      <Segmented label="Rehearsal mode" options={options} value={selected} onChange={setSelected}/>
      <Segmented label="Unavailable choice" options={options} value="meaning" onChange={() => {}} disabled/>
      <Segmented label="Long choice" options={[{value:"short",label:"Short"},{value:"long",label:"An extended choice for longer speeches"}]} value="long" onChange={() => {}}/>
      {(["hover", "pressed", "focused"] as const).map(state => <Segmented key={state} label={state === "hover" ? "Hover" : state === "pressed" ? "Pressed" : "Keyboard focus"} options={options} value="meaning" onChange={() => {}} className={`dgn-preview-${state}`}/>)}
    </Group>
    <Group title="Sliders">
      <Slider label="Script text size" min={1} max={5} value={value} onChange={setValue} formatValue={v => `${v} of 5`}/>
      <Slider label="Unavailable text size" min={1} max={5} value={3} onChange={() => {}} disabled formatValue={v => `${v} of 5`}/>
      <Slider label="Hover" min={1} max={5} value={2} onChange={() => {}} className="dgn-preview-hover"/>
      <Slider label="Pressed" min={1} max={5} value={3} onChange={() => {}} className="dgn-preview-pressed"/>
      <Slider label="Keyboard focus" min={1} max={5} value={4} onChange={() => {}} className="dgn-preview-focused"/>
    </Group>
    <Group title="Text fields">
      <TextField label="Script title" placeholder="Give your speech a title" help="You can rename it later." validate={missing}/>
      <TextField label="Title with an error" initiallyTouched validate={missing} placeholder="Enter a title"/>
      <TextField label="Saved title" defaultValue="My competition speech" disabled/>
      <TextField label="A very long title that wraps naturally within its available space" defaultValue="Good morning, teachers and friends, today I want to talk about courage." className="dgn-preview-focused"/>
      <TextField label="Hover" defaultValue="Competition speech" className="dgn-preview-hover"/>
      <TextArea label="Script" placeholder="Paste or type your speech" help="The field grows as you type." defaultValue={"Good morning, teachers and friends.\nToday I want to talk about courage."}/>
      <TextArea label="Empty script" initiallyTouched error="Paste or type your speech."/>
      <TextArea label="Read-only draft" disabled defaultValue="Your saved speech appears here."/>
      <TextArea label="Keyboard focus" defaultValue="Good morning, teachers and friends." className="dgn-preview-focused"/>
      <TextArea label="Hover" defaultValue="Today I want to talk about courage." className="dgn-preview-hover"/>
    </Group>
    <Group title="Menu">
      <div className="dgn-preview-row"><Menu label="Script options" items={menuItems}/><Menu label="Unavailable" items={menuItems} disabled/></div>
      <p className="dgn-preview-feedback">{lastAction}</p>
      <div className="glass glass--dense menu dgn-menu-surface dgn-preview-overlay" inert aria-hidden="true">
        <button className="dgn-menu-item dgn-preview-focused">Rename</button>
        <button className="dgn-menu-item dgn-preview-hover">Archive</button>
        <button className="dgn-menu-item dgn-preview-pressed">Download</button>
        <button className="dgn-menu-item" disabled>Delete</button>
      </div>
    </Group>
    <Group title="Dialog">
      <Button ref={dialogOpener} onClick={() => setDialog(true)}>Open dialog</Button>
      <Dialog open={dialog} onClose={() => setDialog(false)} title="Rename script" returnFocusRef={dialogOpener}
        actions={[{ label: "Save changes", onClick: () => { setDialog(false); setLastAction("Script renamed."); }}]}>
        <TextField label="New title" defaultValue="My competition speech"/>
      </Dialog>
      <div className="glass glass--dense dgn-dialog-panel dgn-preview-overlay" inert aria-hidden="true">
        <h2>Rename script</h2><div className="dgn-dialog-body">Give this speech a name you will recognise.</div>
        <div className="dgn-dialog-actions"><Button variant="quiet" className="dgn-preview-focused">Cancel</Button><Button variant="primary">Save changes</Button></div>
      </div>
    </Group>
    <Group title="Notifications">
      <div className="dgn-preview-row"><Button onClick={notice}>Archive script</Button><Button variant="quiet" onClick={() => push({message:"Draft saved."})}>Save draft</Button></div>
      <div className="glass glass--dense toast dgn-toast dgn-preview-overlay" inert aria-hidden="true"><span className="dgn-toast-message">Script archived.</span><Button size="small" variant="quiet">Undo</Button><IconButton size="small" variant="quiet" label="Dismiss" icon={<Glyph kind="close"/>}/></div>
      <div className="glass glass--dense toast dgn-toast dgn-preview-overlay" inert aria-hidden="true"><span className="dgn-toast-message">Draft saved.</span><IconButton size="small" variant="quiet" label="Dismiss" icon={<Glyph kind="close"/>}/></div>
    </Group>
    <Group title="New script tiles">
      <div className="dgn-preview-tiles">
        <Sample caption="Default"><Tile label="Paste or type" icon={<Glyph kind="text"/>}/></Sample>
        <Sample caption="Hover"><Tile label="Open a file" icon={<Glyph kind="file"/>} className="dgn-preview-hover"/></Sample>
        <Sample caption="Pressed"><Tile label="Photo of a paper script" icon={<Glyph kind="photo"/>} className="dgn-preview-pressed"/></Sample>
        <Sample caption="Focused"><Tile label="Dictate" icon={<Glyph kind="mic"/>} className="dgn-preview-focused"/></Sample>
        <Sample caption="Disabled"><Tile label="Open a file" icon={<Glyph kind="file"/>} disabled/></Sample>
        <Sample caption="Long label"><Tile label="Import a photograph of your handwritten competition speech" icon={<Glyph kind="photo"/>}/></Sample>
      </div>
    </Group>
  </article>;
}

export function ComponentsPreview() {
  return <ToastProvider>
    <main className="dgn-components-preview">
      <header className="dgn-preview-heading"><p>don't get nervous!</p><h1>Components</h1><p>Interactive controls and their states, on both surfaces.</p></header>
      <div className="dgn-preview-surfaces"><Gallery sheet={false}/><Gallery sheet/></div>
    </main>
  </ToastProvider>;
}
