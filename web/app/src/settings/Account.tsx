import { useEffect, useRef, useState } from "react";
import { Button } from "../components/Button.tsx";
import { Dialog } from "../components/Dialog.tsx";
import { Toggle } from "../components/Toggle.tsx";
import { useToast } from "../components/Toast.tsx";
import { useAccount, useAccountActions, type AccountSnapshot, type AccountSwitchChoice } from "../data/account.ts";
import { backupFileName, isSafari, persistenceRefusedText, persistenceText, restoreFailureText, restoredText, syncText } from "./accountText.ts";

const clientID: string | undefined = import.meta.env.VITE_GOOGLE_CLIENT_ID || undefined;
const config = clientID ? { clientID } : undefined;
const errorText = (error: unknown) => error instanceof Error ? error.message : "Couldn't complete that.";

function SwitchDialog({ state }: { state: NonNullable<AccountSnapshot["accountSwitch"]> }) {
  const data = useAccountActions();
  const toast = useToast();
  // Keep the identity of the choice that was on screen, as the data layer requires.
  const confirmation = useRef(state.confirmation).current;
  const choose = (choice: AccountSwitchChoice) => void data.resolveAccountSwitch(choice, confirmation).catch(error => toast({ message: errorText(error) }));
  const from = state.previousAccount ?? "no account";
  return <Dialog open title="Speeches from another account" onClose={() => choose("keepLocal")}
    actions={[
      { label: "Clear them", onClick: () => choose("clear") },
      { label: `Move to ${state.nextAccount}`, variant: "primary", onClick: () => choose("move") },
    ]}>
    <p>The speeches on this device belong to {from}. Cancel keeps them on this device only, without syncing.</p>
  </Dialog>;
}

function Sync({ state }: { state: AccountSnapshot }) {
  const data = useAccountActions();
  const toast = useToast();
  const run = (work: () => Promise<unknown>) => void work().catch(error => toast({ message: errorText(error) }));
  useEffect(() => { if (config && !state.email) void data.prepare(config).catch(() => undefined); }, [data, state.email]);
  if (!config) return <p className="settings-lede">Drive sync isn't set up in this copy of the app, so your speeches stay on this device.</p>;
  const reconnect = state.lastError && (state.lastError.reason === "notSignedIn" || state.lastError.reason === "unauthorized");
  if (!state.email) return <>
    <p className="settings-lede">Sign in to keep your speeches and takes in step on all your devices. The app can only see its own hidden folder in your Drive.</p>
    <Button variant="primary" busy={state.operation === "signingIn" || state.operation === "restoring"} onClick={() => run(() => data.signIn(config))}>Sign in with Google</Button>
    {state.lastError && <p className="settings-note" role="alert">{state.lastError.message}</p>}
  </>;
  return <>
    <p className="settings-account">Signed in as <strong>{state.email}</strong></p>
    <p className="settings-note" role="status">{syncText(state)}</p>
    {state.lastError && <p className="settings-note" role="alert">{state.lastError.message}</p>}
    <div className="settings-actions">
      {reconnect
        ? <Button variant="primary" busy={state.operation === "signingIn"} onClick={() => run(() => data.signIn(config))}>Reconnect</Button>
        : state.syncEnabled
          ? <Button busy={state.sync.kind === "syncing"} onClick={() => run(data.syncNow)}>Sync now</Button>
          : <Button busy={state.operation === "startingSync"} onClick={() => run(data.startSync)}>Turn on sync</Button>}
      <Button variant="quiet" busy={state.operation === "signingOut"} onClick={() => run(data.signOut)}>Sign out</Button>
    </div>
  </>;
}

export function Account() {
  const state = useAccount(config);
  const data = useAccountActions();
  const toast = useToast();
  const [recordingsInBackup, setRecordingsInBackup] = useState(false);
  const [refused, setRefused] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [restored, setRestored] = useState<{ text: string; failed: boolean }>();
  const file = useRef<HTMLInputElement>(null);
  const run = (work: () => Promise<unknown>) => void work().catch(error => toast({ message: errorText(error) }));
  if (state.deviceRemoved) return <section>
    <h2>This device</h2>
    <p className="settings-lede">Everything was removed from this device.</p>
    <Button variant="primary" onClick={() => location.reload()}>Start again</Button>
  </section>;
  const download = () => run(async () => {
    const blob = await data.exportBackup({ includeRecordings: recordingsInBackup });
    const url = URL.createObjectURL(blob);
    const link = Object.assign(document.createElement("a"), { href: url, download: backupFileName(new Date()) });
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  const persistence = persistenceText(state.persistence, { safari: isSafari(navigator.userAgent), sync: !!config });
  return <>
    <section aria-labelledby="settings-sync-heading" data-setting="google-drive-sync">
      <h2 id="settings-sync-heading">Google Drive sync</h2>
      <Sync state={state}/>
      {config && <div className="settings-effect settings-gap" data-setting="upload-recordings">
        <Toggle label="Upload recordings" checked={!!state.uploadRecordings} onChange={on => run(() => data.setUploadRecordings(on))}/>
        <p>Your takes' audio goes to your Drive, so your other devices can play it back.</p>
      </div>}
    </section>
    <section aria-labelledby="settings-device-heading" data-setting="this-device">
      <h2 id="settings-device-heading">This device</h2>
      {persistence && <p className="settings-lede">{persistence}</p>}
      {state.persistence?.status === "atRisk" && <Button onClick={() => run(async () => setRefused((await data.requestPersistence()).status === "atRisk"))}>Keep my data on this device</Button>}
      {refused && state.persistence?.status === "atRisk" && <p className="settings-note" role="status">
        {persistenceRefusedText({ safari: isSafari(navigator.userAgent), sync: !!config })}</p>}
    </section>
    <section aria-labelledby="settings-backup-heading" data-setting="backup">
      <h2 id="settings-backup-heading">Backup</h2>
      <div className="settings-effect" data-setting="include-recordings">
        <Toggle label="Include recordings" checked={recordingsInBackup} onChange={setRecordingsInBackup}/>
        <p>Recordings make the file much bigger.</p>
      </div>
      <div className="settings-actions settings-gap">
        <Button onClick={download}>Download a backup</Button>
        <Button variant="quiet" onClick={() => file.current?.click()}>Restore a backup</Button>
        <input ref={file} type="file" accept=".json,application/json" hidden onChange={event => {
          const chosen = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (!chosen) return;
          setRestored(undefined);
          data.importBackup(chosen).then(result => setRestored({ text: restoredText(result), failed: false }),
            async error => setRestored({ text: restoreFailureText(await chosen.text().catch(() => ""), error), failed: true }));
        }}/>
      </div>
      {restored && <p className={restored.failed ? "dgn-field-error settings-restore-error" : "settings-note"} role={restored.failed ? "alert" : "status"}>{restored.text}</p>}
    </section>
    <section aria-labelledby="settings-remove-heading" data-setting="remove-from-this-device">
      <h2 id="settings-remove-heading">Remove from this device</h2>
      <p className="settings-lede">Deletes every speech, take and recording on this device{state.email ? " and signs you out. Copies in your Drive stay" : ". Download a backup first if you want to keep anything"}.</p>
      {state.deviceRemovalBlocked && <p className="settings-note" role="status">Close the app in your other tabs to finish removing.</p>}
      <Button className="settings-danger" busy={state.operation === "removing"} onClick={() => setConfirmRemove(true)}>{state.email ? "Sign out and remove" : "Remove everything"}</Button>
    </section>
    <Dialog open={confirmRemove} onClose={() => setConfirmRemove(false)} title="Remove everything from this device?"
      actions={[{ label: "Remove", variant: "primary", onClick: () => { setConfirmRemove(false); run(data.signOutAndRemoveData); } }]}>
      <p data-destructive="">This can't be undone on this device.</p>
    </Dialog>
    {state.accountSwitch?.status === "choiceRequired" && <SwitchDialog key={state.accountSwitch.confirmation} state={state.accountSwitch}/>}
  </>;
}
