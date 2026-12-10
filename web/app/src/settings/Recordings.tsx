import { Segmented } from "../components/Segmented.tsx";
import { Toggle } from "../components/Toggle.tsx";
import { useToast } from "../components/Toast.tsx";
import { useSettings, useSettingsActions } from "../data/settings.ts";
import { retentionDays, retentionOptions, retentionValue } from "./scriptDefaults.ts";

export function Recordings() {
  const { recordings } = useSettings();
  const data = useSettingsActions();
  const toast = useToast();
  const attempt = (work: Promise<void>) => void work.catch((error: unknown) =>
    toast({ message: error instanceof Error ? error.message : "Couldn't save that change." }));
  return <>
    <section aria-labelledby="settings-audio-heading">
      <h2 id="settings-audio-heading">Audio</h2>
      <div className="settings-effect" data-setting="keep-recordings">
        <Toggle label="Keep recordings" checked={recordings.keepAudio} onChange={on => attempt(data.setKeepAudio(on))}/>
        <p>{recordings.keepAudio ? "Each take keeps its audio, so you can listen back." : "Takes are saved without audio, and nothing is recorded."}</p>
      </div>
    </section>
    <section aria-labelledby="settings-cleared-heading" data-setting="clear-deleted-recordings">
      <h2 id="settings-cleared-heading">Deleted recordings</h2>
      <Segmented label="Clear deleted recordings" value={retentionValue(recordings.clearDeletedAfterDays)}
        options={retentionOptions(recordings.clearDeletedAfterDays)}
        onChange={value => attempt(data.setClearDeletedAfterDays(retentionDays(value)))}/>
      <p className="settings-note">A deleted take keeps its audio this long, on every device, in case you undo.</p>
    </section>
  </>;
}
