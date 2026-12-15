// The compact bar under stash's scene player. Stateless: everything comes
// in as props (see ToySyncSlot.tsx). Lists the connected devices by
// instance name with the script tracks that drive them in this scene
// (battery, meter; a sensor's reading), links to the devices page, a
// calibration link when an e-stim device needs one, and Stop for everything.
// Connecting is not done here: the navbar menu and the devices page do it.
import type { DeviceEntry } from "../devices/manager.ts";
import { sensorText } from "../devices/sensor.ts";
import { calibrateStartHref, DEVICES_ROUTE } from "../pages/links.ts";
import type { EdgingStatus } from "../edging/controller.ts";
import { edgingNote } from "../edging/view.ts";
import { pluginApi } from "../ui/pluginApi.ts";
import { OutputMeters } from "../ui/Meter.tsx";
import {
  batteryLow,
  batteryWarnings,
  deviceMessages,
  gainNote,
  liveEntries,
  needingCalibration,
  NO_DEVICE_TEXT,
  pressureWarnings,
  scriptNote,
  tracksText,
  type ScriptState,
} from "./view.ts";

export interface ToySyncBarProps {
  entries: DeviceEntry[];
  interactive: boolean;
  scriptState: ScriptState;
  gain: number;
  /** what edging is doing; a line of its own while it is armed */
  edging?: EdgingStatus;
  /** the script tracks driving a device in this scene (instance id); undefined: no script yet, or a sensor */
  tracks?(instanceId: string): readonly string[] | undefined;
  onStop(): void;
}

export function ToySyncBar(props: ToySyncBarProps) {
  const { Link } = pluginApi().libraries.ReactRouterDOM;
  const live = liveEntries(props.entries);
  const calibrate = needingCalibration(props.entries);
  const note = scriptNote(props.interactive, props.scriptState);
  const gainText = gainNote(props.gain);
  const nameOf = (e: DeviceEntry) => e.name;
  const messages = deviceMessages(props.entries, nameOf);
  const lowBatteries = [...pressureWarnings(props.entries, nameOf), ...batteryWarnings(props.entries, nameOf)];
  const edging = edgingNote(props.edging);

  return (
    <div className="toysync" role="group" aria-label="Toy Sync">
      <div className="toysync-row">
        <Link to={DEVICES_ROUTE} className="toysync-brand" title="Devices, mapping and calibration">
          Toy Sync
        </Link>
        {live.map((e) => (
          <span key={e.instanceId} className="toysync-dev">
            <span className="toysync-device" title={e.status.device ? `${nameOf(e)} · ${e.status.device}` : nameOf(e)}>
              {e.status.connection === "connecting" ? `${nameOf(e)}: connecting…` : nameOf(e)}
            </span>
            {e.status.connection === "connected" && <Tracks tracks={props.tracks?.(e.instanceId)} />}
            {e.status.connection === "connected" && e.status.battery !== undefined && (
              <span className={batteryLow(e.status) ? "toysync-battery toysync-battery-low" : "toysync-battery"} title="Battery">
                {e.status.battery} %
              </span>
            )}
            {e.status.connection === "connected" &&
              (e.status.sensor ? (
                <span className="toysync-reading" title="Pressure">
                  {sensorText(e.status)}
                </span>
              ) : (
                <OutputMeters output={e.status.output} name={nameOf(e)} />
              ))}
          </span>
        ))}
        {live.length === 0 && <span className="toysync-muted">{NO_DEVICE_TEXT}</span>}
        {gainText && <span className="toysync-gain">{gainText}</span>}
        {calibrate && (
          <Link to={calibrateStartHref(calibrate.instanceId)} className="toysync-calibrate">
            Calibrate {nameOf(calibrate)}
          </Link>
        )}
        {live.length > 0 && (
          <span className="toysync-actions">
            <button
              type="button"
              className="btn btn-danger btn-sm toysync-btn"
              onClick={props.onStop}
              aria-label="Stop every device and disconnect"
            >
              Stop
            </button>
          </span>
        )}
      </div>
      {messages.map((m) => (
        <div key={m.text} className={m.error ? "toysync-message toysync-error" : "toysync-message"} role="status">
          {m.text}
        </div>
      ))}
      {lowBatteries.map((text) => (
        <div key={text} className="toysync-message toysync-warning" role="status">
          {text}
        </div>
      ))}
      {edging && (
        <div className={edging.attention ? "toysync-message toysync-warning" : "toysync-note"} role="status">
          {edging.text}
        </div>
      )}
      {note && <div className="toysync-note">{note}</div>}
    </div>
  );
}

/** "← stroke, twist": where a device's output comes from */
function Tracks(props: { tracks: readonly string[] | undefined }) {
  if (!props.tracks) return null;
  const text = tracksText(props.tracks);
  return (
    <span className={props.tracks.length ? "toysync-tracks" : "toysync-tracks toysync-tracks-none"} title={`Script tracks: ${text}`}>
      ← {text}
    </span>
  );
}
