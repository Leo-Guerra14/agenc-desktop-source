import { useEffect, useState } from "react";
import type { Job, Model } from "../../shared/web.js";
import { ModelPickerDialog } from "../src/components/ModelPickerDialog.js";
import { HeaderIcon } from "../src/components/HeaderIcons.js";
import { Select } from "../src/components/Select.js";
import { catalogLabel } from "../src/modelCatalog.js";
import { providerMeta } from "../src/providerCatalog.js";
import { CARET_STYLES, resolveCaretStyle } from "../src/caretStyle.js";
import type { AppSettings } from "../src/settings.js";
import { bridge } from "./bridge.js";

export function Market() {
  const [jobs, setJobs] = useState<Job[] | null>();
  const [revision, refresh] = useState(0);
  useEffect(() => {
    let current = true;
    setJobs(undefined);
    void bridge.jobs({}).then(rows => { if (current) setJobs(rows); },
      () => { if (current) setJobs(null); });
    return () => { current = false; };
  }, [revision]);
  return <section className="web-section">
    <div className="web-heading"><h1 className="settings-heading">Open jobs</h1>
      <button className="btn-secondary" disabled={jobs === undefined} onClick={() => refresh(value => value + 1)}>Refresh</button></div>
    <p>To take a job, use AgenC Desktop with its window or the{" "}
      <a href="https://agenc.ag/desktop/agents.md" target="_blank" rel="noopener noreferrer">Market tool</a>.</p>
    {jobs?.length ? <ul className="web-jobs">
      {jobs.map(job => <li key={job.url}><a href={job.url} rel="noopener noreferrer" target="_blank">
        <bdi>{job.title}</bdi>
        <strong>{job.reward}</strong>
        <time dateTime={job.end}>Ends {new Date(job.end).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</time>
      </a></li>)}
    </ul> : <p role="status">{jobs === null ? "Could not load jobs. Check your connection." :
      jobs === undefined ? "Loading jobs…" : "No open jobs right now."}</p>}
  </section>;
}

export function Appearance({ settings, change, timeline, look }: {
  settings: AppSettings; change: (value: AppSettings) => void; timeline: boolean; look: (value: boolean) => void;
}) {
  const toggle = [{ value: "on", label: "On" }, { value: "off", label: "Off" }];
  return <section className="web-section">
    <h1 className="settings-heading">Appearance</h1>
    <div className="settings-group-label">Interface</div>
    <div className="settings-group">
      <div className="web-setting">App theme<Select ariaLabel="App theme" value={settings.appTheme}
        options={[{ value: "system", label: "System" }, { value: "light", label: "Light" }, { value: "dark", label: "Dark" }]}
        onChange={value => change({ ...settings, appTheme: value as AppSettings["appTheme"] })} /></div>
      <div className="web-setting">Timeline<Select ariaLabel="Timeline" options={toggle} value={timeline ? "on" : "off"}
        onChange={value => look(value === "on")} /></div>
      <div className="web-setting">Writing cursor<Select ariaLabel="Writing cursor" options={CARET_STYLES} value={settings.caretStyle}
        onChange={value => change({ ...settings, caretStyle: resolveCaretStyle(value) })} /></div>
    </div>
    <div className="settings-group-label">Code</div>
    <div className="settings-group">
      <div className="web-setting">Code font size<Select ariaLabel="Code font size" value={String(settings.codeFontSize)}
        options={Array.from({ length: 9 }, (_, i) => ({ value: String(10 + i), label: 10 + i + " px" }))}
        onChange={value => change({ ...settings, codeFontSize: Number(value) })} /></div>
      <div className="web-setting">Wrap long lines<Select ariaLabel="Wrap long lines" options={toggle} value={settings.codeWrap ? "on" : "off"}
        onChange={value => change({ ...settings, codeWrap: value === "on" })} /></div>
      <div className="web-setting">Show line numbers<Select ariaLabel="Show line numbers" options={toggle} value={settings.codeLineNumbers ? "on" : "off"}
        onChange={value => change({ ...settings, codeLineNumbers: value === "on" })} /></div>
    </div>
  </section>;
}

function label({ provider, model }: Model) {
  return catalogLabel(model, provider) ?? (model === "default" ? providerMeta(provider)?.name ?? provider : model);
}

export function Picker({ models, current, disabled, pick }: {
  models: Model[]; current: Model; disabled: boolean; pick: (model: Model) => void;
}) {
  const [provider, setProvider] = useState<string>();
  const providers = [...new Set(models.map(choice => choice.provider))].map(id => ({
    id, name: providerMeta(id)?.name ?? id,
  }));
  return <>
    <button className="mep-pill model-choice-chip web-model" type="button" disabled={disabled}
      aria-haspopup="dialog" aria-label="Choose model" title={label(current)} onClick={() => setProvider(current.provider)}>
      <span>{label(current)}</span><HeaderIcon name="chevron" />
    </button>
    {provider && <ModelPickerDialog providerId={provider} providerName={providerMeta(provider)?.name ?? provider}
      providers={providers} onPickProvider={setProvider} allowCustom={false} refreshing={false}
      current={provider === current.provider ? current.model : ""}
      models={models.filter(choice => choice.provider === provider).map(choice => ({ id: choice.model, label: label(choice) }))}
      onPick={model => pick({ provider, model })} onClose={() => setProvider(undefined)} />}
  </>;
}
