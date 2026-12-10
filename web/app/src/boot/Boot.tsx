// What the app shows before and around the screens: opening the library, a library that won't open, and a route that
// leads nowhere. Plain words, one action each.
import type { ReactNode } from "react";
import { Button } from "../components/Button.tsx";
import { Logo } from "../components/Logo.tsx";
import { messageForError } from "../data/messages.ts";
import "./boot.css";

function Panel({ title, children, busy = false, header }: { title: string; children?: ReactNode; busy?: boolean; header?: ReactNode }) {
  return <main className="boot" aria-busy={busy || undefined}>
    {header}
    <div className="boot-panel">
      <h1 className="boot-title">{title}</h1>
      {children}
    </div>
  </main>;
}

export function BootLoading({ what = "Opening your library…" }: { what?: string }) {
  return <Panel title={what} busy><span className="boot-dots" role="status" aria-label={what}><i/><i/><i/></span></Panel>;
}

export function BootError({ error, retry }: { error: unknown; retry: () => void }) {
  const message = messageForError(error);
  return <Panel title="Your library didn't open">
    <p className="boot-text" role="alert">{message.text}</p>
    {message.fix && <p className="boot-text boot-quiet">{message.fix}</p>}
    <div className="boot-actions"><Button variant="primary" onClick={retry}>Try again</Button></div>
  </Panel>;
}

/** A route that leads nowhere keeps the app's header, so the logo still leads Home. */
export function NotFound({ title, text, actions }: { title: string; text: string; actions: ReactNode }) {
  return <Panel title={title} header={<header className="boot-header"><Logo /></header>}>
    <p className="boot-text">{text}</p>
    <div className="boot-actions">{actions}</div>
  </Panel>;
}
