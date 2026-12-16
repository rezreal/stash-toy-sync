// /toysync: the devices (connect, disconnect, test, stop, battery, live
// meters, calibration; sensors show their reading instead), how scripts map
// onto them with the mapping of the open or last scene, and a summary of the
// settings.
//
// Devices are grouped by kind; each instance is a card with its nickname
// (renamed inline), and every kind can get another instance ("Add another
// …"); extra instances can be removed again (after a confirmation).
import { isCalibratable } from "../devices/calibration.ts";
import type { DeviceEntry } from "../devices/manager.ts";
import { isSensor, OVER_INFLATED_TEXT, overInflated, sensorText } from "../devices/sensor.ts";
import { DRIVERS, driverLabel } from "../devices/registry.ts";
import type { DeviceKind, ToyDevice } from "../devices/types.ts";
import { getRuntime, type Runtime } from "../runtime.ts";
import type { SceneInfo } from "../sync/scene.ts";
import { EDGING_DENSITY_MAX, EDGING_DENSITY_MIN, type Settings } from "../sync/settings.ts";
import { mergePluginConfig } from "../stash/pluginConfig.ts";
import { densityShare, densityText, edgingNote, slowestText, suggestedThreshold } from "../edging/view.ts";
import { durationText, recordingFileName, type RecordingSummary } from "../edging/recording.ts";
import { defaultNow } from "../util/timers.ts";
import { batteryLow } from "../player/view.ts";
import { useDeviceEntries, useEdging, useLastScene, useSyncedSettings } from "../ui/hooks.ts";
import { Meter, OutputMeters } from "../ui/Meter.tsx";
import { PLUGIN_ID, pluginApi } from "../ui/pluginApi.ts";
import { isSelfTimed } from "../mapping/effective.ts";
import { renderDriverComponent } from "../ui/ErrorBoundary.tsx";
import { TcodePlayerNotice } from "../ui/TcodePlayerNotice.tsx";
import { calibrationSummary, connectionText, edgingNudgeText, instanceGroups, mappingRows, settingsRows } from "./devicesView.ts";
import { calibrateStartHref } from "./links.ts";
import { SafetyBox } from "./SafetyBox.tsx";

export function DevicesPage() {
  const rt = getRuntime();
  const settings = useSyncedSettings(rt);
  const entries = useDeviceEntries(rt.manager);
  const scene = useLastScene(rt.scene);
  const kinds = rt.manager.kinds();

  // devices granted on an earlier visit reconnect without a click
  React.useEffect(() => {
    void rt.manager.resumeAll();
  }, [rt]);

  return (
    <div className="toysync-page">
      <h1 className="toysync-h1">Toy Sync</h1>
      <p className="toysync-lead">
        Drives your devices from the funscript of the scene playing in stash's player. Connect them here or from the bar
        under the player; output only runs while a scene with a script plays, and stops on pause, seek and stop.
      </p>

      <TcodePlayerNotice />

      <section aria-labelledby="toysync-devices-h">
        <h2 id="toysync-devices-h" className="toysync-h2">
          Devices
        </h2>
        {kinds.length === 0 && <p className="toysync-muted">No device drivers are installed in this build.</p>}
        {kinds.length > 0 && instanceGroups(kinds, entries).length === 0 && (
          <p className="toysync-muted">No devices yet. Pick yours below and add it; only added devices show up in the menus.</p>
        )}
        {instanceGroups(kinds, entries).map((g) => (
          <KindGroup key={g.kind} rt={rt} kind={g.kind} entries={g.entries} />
        ))}
        {kinds.length > 0 && <AddDevice rt={rt} kinds={kinds} />}
        <SafetyBox compact />
      </section>

      <EdgingSection rt={rt} settings={settings} />

      <MappingSection scene={scene} settings={settings} />

      <section aria-labelledby="toysync-settings-h">
        <h2 id="toysync-settings-h" className="toysync-h2">
          Settings
        </h2>
        <p className="toysync-muted">
          Settings live in Settings › Plugins › Toy Sync; changes apply right away. Current values:
        </p>
        <dl className="toysync-settings">
          {settingsRows(settings).map(([k, v]) => (
            <div key={k} className="toysync-settings-row">
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}

/** "Add a device": a choice of every driver in this build */
function AddDevice(props: { rt: Runtime; kinds: readonly DeviceKind[] }) {
  const { rt, kinds } = props;
  const [kind, setKind] = React.useState<DeviceKind | "">("");
  const description = kind ? DRIVERS.get(kind)?.info.description : undefined;
  return (
    <div className="toysync-row toysync-add-device">
      <label htmlFor="toysync-add-kind" className="mb-0">
        Add a device
      </label>
      <select
        id="toysync-add-kind"
        className="form-control form-control-sm toysync-select"
        value={kind}
        onChange={(e) => setKind(e.target.value as DeviceKind | "")}
      >
        <option value="">Choose…</option>
        {kinds.map((k) => (
          <option key={k} value={k}>
            {driverLabel(k)}
          </option>
        ))}
      </select>
      <button
        type="button"
        className="btn btn-primary btn-sm toysync-btn"
        disabled={!kind}
        onClick={() => {
          if (!kind) return;
          rt.manager.addDevice(kind);
          setKind("");
        }}
      >
        Add
      </button>
      {description && <span className="toysync-muted toysync-small">{description}</span>}
    </div>
  );
}

/** one device kind: its instances' cards and "Add another …" */
function KindGroup(props: { rt: Runtime; kind: DeviceKind; entries: DeviceEntry[] }) {
  const { rt, kind, entries } = props;
  const label = driverLabel(kind);
  const description = DRIVERS.get(kind)?.info.description;
  const headId = `toysync-kind-${kind.replace(/[^a-zA-Z0-9_-]/g, "_")}-h`;
  // no instance at all: the driver failed to start (logged)
  if (entries.length === 0) return null;
  return (
    <div className="toysync-kind" role="group" aria-labelledby={headId}>
      <div className="toysync-kind-head">
        <h3 id={headId} className="toysync-h3">
          {label}
        </h3>
        {description && <span className="toysync-muted toysync-small">{description}</span>}
      </div>
      <div className="toysync-cards">
        {entries.map((e) => (
          <DeviceCard key={e.instanceId} rt={rt} entry={e} />
        ))}
      </div>
      <div className="toysync-row">
        <button type="button" className="btn btn-link btn-sm toysync-btn" onClick={() => rt.manager.addInstance(kind)}>
          Add another {label}
        </button>
      </div>
    </div>
  );
}

/** the instance's nickname, renamed in place (Enter or leaving the field saves, Escape cancels) */
function InstanceName(props: { rt: Runtime; instanceId: string; name: string }) {
  const { rt, instanceId, name } = props;
  const [editing, setEditing] = React.useState(false);
  const [draft, setDraft] = React.useState(name);
  const input = React.useRef<HTMLInputElement | null>(null);
  const button = React.useRef<HTMLButtonElement | null>(null);
  // the field can blur after Enter / Escape already finished it: finish once
  const open = React.useRef(false);
  React.useEffect(() => {
    if (editing) input.current?.select();
  }, [editing]);
  const finish = (save: boolean) => {
    if (!open.current) return;
    open.current = false;
    if (save) rt.manager.renameInstance(instanceId, draft);
    setEditing(false);
    // back to the button, so keyboard users don't lose their place
    window.setTimeout(() => button.current?.focus(), 0);
  };
  if (editing) {
    return (
      <input
        ref={input}
        type="text"
        className="form-control form-control-sm toysync-name-input"
        aria-label={`Name of ${name}`}
        maxLength={60}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            finish(true);
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            finish(false);
          }
        }}
        onBlur={() => finish(true)}
      />
    );
  }
  return (
    <span className="toysync-name">
      <span className="toysync-h3 toysync-name-text">{name}</span>
      <button
        ref={button}
        type="button"
        className="btn btn-link btn-sm toysync-btn toysync-rename"
        aria-label={`Rename ${name}`}
        title="Rename"
        onClick={() => {
          setDraft(name);
          open.current = true;
          setEditing(true);
        }}
      >
        Rename
      </button>
    </span>
  );
}

function DeviceCard(props: { rt: Runtime; entry: DeviceEntry }) {
  const { Link } = pluginApi().libraries.ReactRouterDOM;
  const { rt, entry } = props;
  const { instanceId, kind } = entry;
  const device: ToyDevice | undefined = rt.manager.device(instanceId);
  const status = entry.status;
  const label = entry.name;
  const connected = status.connection === "connected";
  const busy = connected || status.connection === "connecting";
  const calibratable = isCalibratable(device) ? device : undefined;
  const name = status.device || label;
  const selfTimed = isSelfTimed(device);
  // an input device: a reading instead of output, nothing to test or stop
  const sensor = isSensor(device);
  const reading = sensorText(status);
  const program = selfTimed ? rt.manager.program(instanceId) : null;
  let actions: readonly { id: string; label: string; run(): void }[] = [];
  try {
    actions = device?.actions?.() ?? [];
  } catch (err) {
    console.error(`[toysync] ${instanceId} actions failed`, err);
  }
  const remove = () => {
    const ok = window.confirm(
      `Remove “${label}”? It is disconnected and this browser forgets which ${driverLabel(kind)} it was. ` +
        "Its calibration stays stored, and scenes keep its saved mapping.",
    );
    if (ok) rt.manager.removeInstance(instanceId);
  };

  return (
    <div className={`toysync-card${status.needsCalibration ? " toysync-card-attention" : ""}`}>
      <div className="toysync-card-head">
        <InstanceName rt={rt} instanceId={instanceId} name={label} />
        <span className={`toysync-pill toysync-pill-${status.connection}`}>{connectionText(status)}</span>
      </div>
      {selfTimed && (
        <div className="toysync-card-line toysync-muted">
          Times its own output from the video.{" "}
          {program ? `Playing scene ${program.sceneId}'s script (${Object.keys(program.mapping).length} mapped channels).` : "No scene with a script open."}
        </div>
      )}
      {(status.device || status.battery !== undefined) && (
        <div className="toysync-card-line">
          {status.device && <span>{status.device}</span>}
          {status.battery !== undefined && (
            <span className={batteryLow(status) ? "toysync-battery toysync-battery-low" : "toysync-battery"}>
              Battery {status.battery} %{batteryLow(status) ? " (low: charge it before a long session)" : ""}
            </span>
          )}
        </div>
      )}
      {overInflated(status) && (
        <div className="toysync-message toysync-warning" role="alert">
          Warning: {OVER_INFLATED_TEXT}
        </div>
      )}
      {connected && !sensor && (
        <div className="toysync-card-line">
          <span className="toysync-muted">Output</span>
          <OutputMeters output={status.output} name={name} />
        </div>
      )}
      {connected && reading !== undefined && (
        <div className="toysync-card-line">
          <span className="toysync-muted">Pressure</span>
          <span className="toysync-reading">{reading}</span>
        </div>
      )}
      {status.message && (
        <div className={status.connection === "error" ? "toysync-message toysync-error" : "toysync-message"} role="status">
          {status.message}
        </div>
      )}
      {calibratable && (
        <div className="toysync-card-line">
          <span className="toysync-muted">Calibration: {calibrationSummary(calibratable.calibration())}</span>
        </div>
      )}
      {status.needsCalibration && (
        <div className="toysync-attention" role="status">
          Needs calibration before it outputs anything.{" "}
          <Link to={calibrateStartHref(instanceId)}>Calibrate</Link>
        </div>
      )}
      <div className="toysync-card-actions">
        {!busy && (
          <button
            type="button"
            className="btn btn-primary btn-sm toysync-btn"
            // the click is the user gesture the Bluetooth picker needs
            onClick={() => void rt.manager.connect(instanceId)}
          >
            Connect
          </button>
        )}
        {busy && (
          <button type="button" className="btn btn-secondary btn-sm toysync-btn" onClick={() => rt.manager.disconnect(instanceId)}>
            Disconnect
          </button>
        )}
        {connected && !sensor && (
          <button type="button" className="btn btn-secondary btn-sm toysync-btn" onClick={() => device?.test()}>
            Test
          </button>
        )}
        {connected && !sensor && (
          <button type="button" className="btn btn-danger btn-sm toysync-btn" onClick={() => device?.stopNow()}>
            Stop
          </button>
        )}
        {actions.map((a) => (
          <button
            key={a.id}
            type="button"
            className="btn btn-secondary btn-sm toysync-btn"
            onClick={() => {
              try {
                a.run();
              } catch (err) {
                console.error(`[toysync] ${instanceId} action ${a.id} failed`, err);
              }
            }}
          >
            {a.label}
          </button>
        ))}
        {calibratable && !status.needsCalibration && (
          <Link to={calibrateStartHref(instanceId)} className="btn btn-link btn-sm toysync-btn">
            {calibratable.calibration() ? "Recalibrate" : "Calibrate"}
          </Link>
        )}
        <button type="button" className="btn btn-link btn-sm toysync-btn toysync-remove" aria-label={`Remove ${label}`} onClick={remove}>
          Remove
        </button>
      </div>
      {device?.settingsPanel !== undefined && (
        <div className="toysync-card-panel">{renderDriverComponent(device.settingsPanel, { device }, `${label} settings`)}</div>
      )}
    </div>
  );
}

/** record a session's readings and download them, for tuning edging */
function RecordingControls(props: { rt: Runtime }) {
  const { rt } = props;
  const [summary, setSummary] = React.useState<RecordingSummary>(() => rt.recorder.summary(defaultNow()));
  const started = React.useRef<Date>(new Date());
  React.useEffect(() => {
    if (!summary.active) return undefined;
    const id = setInterval(() => setSummary(rt.recorder.summary(defaultNow())), 1000);
    return () => clearInterval(id);
  }, [rt, summary.active]);
  const start = () => {
    started.current = new Date();
    rt.recorder.start(defaultNow(), started.current, rt.recordingSettings());
    setSummary(rt.recorder.summary(defaultNow()));
  };
  const mark = () => {
    rt.recorder.mark(defaultNow());
    setSummary(rt.recorder.summary(defaultNow()));
  };
  const stop = () => {
    const file = rt.recorder.stop(defaultNow());
    setSummary(rt.recorder.summary(defaultNow()));
    if (!file) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(file)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = recordingFileName(started.current);
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
  return (
    <details>
      <summary>Recording a session</summary>
      <p className="toysync-muted">
        Records every sensor reading with the density at that moment, each contraction counted, and what edging did,
        to tune edging from. Press <em>Mark</em> when you are at the edge. The file stays on this computer until you
        send it; it holds times and pressures only, nothing about the scene.
      </p>
      <div className="toysync-card-line">
        {summary.active ? (
          <>
            <span className="toysync-reading" role="status">
              {summary.truncated ? "Stopped at " : "Recording "}
              {durationText(summary.ms)}: {summary.readings} readings, {summary.contractions} contractions,{" "}
              {summary.marks} mark{summary.marks === 1 ? "" : "s"}
            </span>
            <button type="button" className="btn btn-secondary btn-sm toysync-btn" onClick={mark} disabled={summary.truncated}>
              Mark: at the edge
            </button>
            <button type="button" className="btn btn-primary btn-sm toysync-btn" onClick={stop}>
              Stop and download
            </button>
          </>
        ) : (
          <button type="button" className="btn btn-secondary btn-sm toysync-btn" onClick={start}>
            Start recording
          </button>
        )}
      </div>
    </details>
  );
}

/** what edging is doing, and how it works */
function EdgingSection(props: { rt: Runtime; settings: Settings }) {
  const { rt, settings } = props;
  const edging = useEdging(rt.edging);
  const note = edgingNote(edging);
  const suggested = suggestedThreshold(edging.peak, EDGING_DENSITY_MIN, EDGING_DENSITY_MAX);
  const [saving, setSaving] = React.useState(false);
  const [saveError, setSaveError] = React.useState<string | undefined>(undefined);
  const useSuggested = () => {
    if (suggested === undefined || saving) return;
    setSaving(true);
    setSaveError(undefined);
    mergePluginConfig(PLUGIN_ID, { edgingDensity: suggested })
      .catch((err: unknown) => setSaveError(err instanceof Error ? err.message : String(err)))
      .finally(() => setSaving(false));
  };
  return (
    <section aria-labelledby="toysync-edging-h">
      <h2 id="toysync-edging-h" className="toysync-h2">
        Edging
      </h2>
      <p>
        With a pressure sensor connected, the plugin can hold the output back when you get close: it counts your
        contractions and how densely they come, in contractions per minute over about the last{" "}
        {settings.edgingWindowSec} s. How hard each one is doesn't matter. The output weakens from half the edge on; at
        the edge ({densityText(settings.edgingDensity)}) every device stops for {settings.edgingCooldownSec}–{settings.edgingCooldownSec + 1} s
        and then comes back over {settings.edgingRampSec} s. It only ever lowers the output, and without a sensor
        reading nothing outputs while it is on. Devices with a nudge give one on the way there (
        {edgingNudgeText(settings.edgingNudgePercent)}), and the video slows down with every device following it (
        {slowestText(settings.edgingSlowest)}; a scene can choose its own in its Interactive tab).
      </p>
      <div className="toysync-card-line">
        <span className="toysync-muted">Contractions</span>
        <Meter value={densityShare(edging)} label="Contractions per minute, as a share of the edge" />
        <span className="toysync-reading">
          {Math.round(edging.density)} / {edging.threshold} per minute
        </span>
      </div>
      <div className="toysync-card-line">
        <span className="toysync-muted">Highest so far</span>
        <span className="toysync-reading">
          {densityText(edging.peak)} ({edging.contractions} counted)
        </span>
        <button type="button" className="btn btn-secondary btn-sm toysync-btn" onClick={() => rt.edging.resetPeak()}>
          Reset
        </button>
        {suggested !== undefined && suggested !== settings.edgingDensity && (
          <button type="button" className="btn btn-secondary btn-sm toysync-btn" disabled={saving} onClick={useSuggested}>
            {saving ? "Saving…" : `Set threshold to ${suggested} per minute`}
          </button>
        )}
      </div>
      {saveError && (
        <div className="toysync-message toysync-warning" role="alert">
          Could not save the threshold: {saveError}
        </div>
      )}
      <details>
        <summary>Finding your threshold</summary>
        <ol className="toysync-list">
          <li>
            Connect the sensor, then insert and inflate the plug as you will wear it. Zeroing isn't needed: only
            changes count. Each contraction should count once (watch <em>counted</em>); breathing or shifting
            shouldn't.
          </li>
          <li>Measure in a scene without the edging tag (or switch edging off in its Interactive tab), so nothing is held back.</li>
          <li>
            Press <em>Reset</em>, then play a scene and stop by hand right before the point of no return. Do that two or
            three times.
          </li>
          <li>
            <em>Highest so far</em> is now the density you reach at the edge. <em>Set threshold</em> takes 90 % of it,
            so the hold comes a little earlier.
          </li>
          <li>
            Then play an edging scene: if it holds without reason (moving or coughing also squeezes the sensor), raise
            the threshold; if it holds too late, lower it. A shorter <em>Edging window</em> (plugin settings) reacts faster
            but jumps more.
          </li>
        </ol>
        <p className="toysync-muted">
          Reset before measuring again: going over the edge gives a much higher value. A contraction counts when the
          pressure rises and falls back; how far it has to rise follows your own contractions (a quarter of the usual
          one, at least 0.5 kPa, within 0.8 s), so the resting pressure and how far the plug is inflated hardly matter.
        </p>
      </details>
      <RecordingControls rt={rt} />
      <div className={note?.attention ? "toysync-message toysync-warning" : "toysync-muted"} role="status">
        {note
          ? note.text
          : settings.edgingTag
            ? `Edging works only in scenes tagged “${settings.edgingTag}” (or switched on in a scene's Interactive tab); there, plugins such as Skilltree can allow release for a while.`
            : "No edging tag is set (Settings › Plugins › Toy Sync): edging works only in scenes switched on in their Interactive tab."}
      </div>
    </section>
  );
}

function MappingSection(props: { scene: SceneInfo | undefined; settings: Settings }) {
  const { Link } = pluginApi().libraries.ReactRouterDOM;
  const { scene, settings } = props;
  return (
    <section aria-labelledby="toysync-mapping-h">
      <h2 id="toysync-mapping-h" className="toysync-h2">
        How scripts drive the devices
      </h2>
      <p>Every 50 ms the plugin turns the script into one frame that every device reads in its own way:</p>
      <ul className="toysync-list">
        <li>
          <strong>Intensity</strong> (overall strength): in speed mode from how fast the stroke moves, in position mode
          from how deep it is. Vibrators use only this.
        </li>
        <li>
          <strong>Balance</strong> (e-stim, between channel A and B): follows the stroke depth: out = A, deepest = B.
        </li>
        <li>
          <strong>Speed</strong> (e-stim pulse frequency): follows the stroke speed, mapped onto{" "}
          {settings.estimSpeedMinHz}–{settings.estimSpeedMaxHz} Hz.
        </li>
        <li>
          <strong>Embedded axes</strong> of multi-axis scripts win over the stroke: <code>volume</code> → intensity,{" "}
          <code>alpha</code> → balance, <code>e1</code>/<code>e2</code> → channel A/B (they replace intensity × balance
          for that channel), <code>pulse_frequency</code> → speed. The <em>Axis mapping</em> setting replaces this
          auto-detection.
        </li>
        <li>Gain from other plugins scales intensity and the channels, never balance or speed.</li>
        <li>
          A scene can have its own mapping per device: open the scene's <strong>Interactive</strong> tab to change
          what each script channel drives, invert it, narrow its range or shift the scene's timing, and save it to the
          scene. What follows is the default without one.
        </li>
      </ul>
      <h3 className="toysync-h3">{scene ? "This scene" : "Current scene"}</h3>
      {!scene && <p className="toysync-muted">Open a scene to see how its script is mapped.</p>}
      {scene && (
        <div className="toysync-scene">
          <div className="toysync-card-line">
            <Link to={`/scenes/${encodeURIComponent(scene.id)}`}>{scene.title || `Scene ${scene.id}`}</Link>
            <span className="toysync-muted">{sceneStateText(scene)}</span>
          </div>
          {scene.mapping && (
            <>
              <table className="toysync-table">
                <thead>
                  <tr>
                    <th scope="col">Part</th>
                    <th scope="col">Comes from</th>
                  </tr>
                </thead>
                <tbody>
                  {mappingRows(scene.mapping, settings.mode).map((r) => (
                    <tr key={r.target}>
                      <td>{r.label}</td>
                      <td>{r.source}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {scene.mapping.problems.length > 0 && (
                <ul className="toysync-list toysync-error">
                  {scene.mapping.problems.map((p) => (
                    <li key={p}>Axis mapping: {p}</li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}

function sceneStateText(scene: SceneInfo): string {
  if (!scene.interactive) return "not interactive (no funscript)";
  switch (scene.scriptState) {
    case "loading":
      return "loading the funscript…";
    case "missing":
      return "no funscript";
    case "error":
      return "the funscript failed to load";
    case "ready":
      return scene.mapping ? "" : "the script has nothing the devices can use";
    default:
      return "";
  }
}
