// The Coyote's fixed pulse feel, per channel a frequency (Hz) and a pulse
// shape (%), used where no script channel drives them (feel.ts):
// - FeelPanel on /toysync (props { device }): the device's own feel, with a
//   Test button that plays the test pulse in that feel
// - SceneFeelPanel on the scene tab (props { device, options, setOptions }):
//   this scene's feel; an empty field uses the device's
import { DEFAULT_FEEL, FEEL_HZ, readHz, readShape, resolveFeel, sceneFeel, withSceneFeel, type ChannelFeel, type FeelChannel, type FeelPatch } from "./feel.ts";
import type { CoyoteDevice } from "./device.ts";

const CHANNELS: readonly FeelChannel[] = ["a", "b"];
const FIELDS: readonly { field: keyof ChannelFeel; label: string; unit: string; min: number; max: number }[] = [
  { field: "hz", label: "Pulse frequency", unit: "Hz", min: FEEL_HZ.min, max: FEEL_HZ.max },
  { field: "shape", label: "Pulse shape", unit: "%", min: 0, max: 100 },
];

const read = (field: keyof ChannelFeel, raw: string) => (field === "hz" ? readHz(raw) : readShape(raw));

/** re-renders when the device's feel (its own or the scene's) changes */
function useFeel(device: CoyoteDevice): void {
  const [, bump] = React.useState(0);
  React.useEffect(() => device.onFeel(() => bump((n) => n + 1)), [device]);
}

/** a number field that keeps what is typed until it reads as a value; empty = unset (when allowed) */
function FeelInput(props: {
  id: string;
  label: string;
  value: number | undefined;
  placeholder?: number;
  min: number;
  max: number;
  field: keyof ChannelFeel;
  onChange(v: number | undefined): void;
}) {
  const shown = props.value === undefined ? "" : String(props.value);
  const [draft, setDraft] = React.useState(shown);
  React.useEffect(() => setDraft(shown), [shown]);
  return (
    <input
      id={props.id}
      type="number"
      min={props.min}
      max={props.max}
      step={1}
      aria-label={props.label}
      placeholder={props.placeholder === undefined ? undefined : String(props.placeholder)}
      className="form-control form-control-sm toysync-num"
      value={draft}
      onChange={(e) => {
        const raw = e.target.value;
        setDraft(raw);
        if (raw.trim() === "") {
          if (props.placeholder !== undefined) props.onChange(undefined);
          return;
        }
        const v = read(props.field, raw);
        if (v !== undefined) props.onChange(v);
      }}
      onBlur={() => setDraft(shown)}
    />
  );
}

function FeelTable(props: {
  idBase: string;
  value(c: FeelChannel, f: keyof ChannelFeel): number | undefined;
  placeholder?(c: FeelChannel, f: keyof ChannelFeel): number;
  onChange(c: FeelChannel, f: keyof ChannelFeel, v: number | undefined): void;
}) {
  return (
    <table className="toysync-table toysync-feel-table">
      <thead>
        <tr>
          <th scope="col">
            <span className="sr-only">Setting</span>
          </th>
          {CHANNELS.map((c) => (
            <th key={c} scope="col">
              Channel {c.toUpperCase()}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {FIELDS.map((f) => (
          <tr key={f.field}>
            <th scope="row">
              {f.label} <span className="toysync-muted">({f.unit})</span>
            </th>
            {CHANNELS.map((c) => (
              <td key={c}>
                <FeelInput
                  id={`${props.idBase}-${c}-${f.field}`}
                  label={`Channel ${c.toUpperCase()} ${f.label.toLowerCase()} (${f.unit})`}
                  value={props.value(c, f.field)}
                  {...(props.placeholder ? { placeholder: props.placeholder(c, f.field) } : {})}
                  min={f.min}
                  max={f.max}
                  field={f.field}
                  onChange={(v) => props.onChange(c, f.field, v)}
                />
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const HELP =
  "Frequency: low = single distinct beats, high = a smooth buzz. Shape: how full each pulse is; lower is softer. " +
  "The strength always comes from the script and your calibration.";

export function FeelPanel(props: { device: CoyoteDevice }) {
  const { device } = props;
  useFeel(device);
  const own = device.deviceFeel();
  const feel = resolveFeel(own);
  const connected = device.status().connection === "connected";
  const calibrated = device.calibration() !== undefined;
  const set = (c: FeelChannel, f: keyof ChannelFeel, v: number | undefined) => {
    const next: FeelPatch = { a: { ...own.a }, b: { ...own.b } };
    next[c] = { ...next[c], [f]: v ?? DEFAULT_FEEL[c][f] };
    device.setDeviceFeel(next);
  };
  return (
    <div className="toysync-feel">
      <h4 className="toysync-h4">Pulse feel</h4>
      <p className="toysync-muted toysync-small">
        Used whenever no script channel drives a channel's pulse frequency or shape; a scene can set its own on its
        Interactive tab. {HELP}
      </p>
      <FeelTable idBase={`toysync-feel-${device.kind}`} value={(c, f) => feel[c][f]} onChange={set} />
      <div className="toysync-row">
        <button
          type="button"
          className="btn btn-secondary btn-sm toysync-btn"
          disabled={!connected || !calibrated}
          title={calibrated ? "A short test pulse in this feel" : "Calibrate first"}
          onClick={() => device.test()}
        >
          Test
        </button>
        <button
          type="button"
          className="btn btn-link btn-sm toysync-btn"
          disabled={Object.keys(own).length === 0}
          onClick={() => device.setDeviceFeel({})}
        >
          Defaults ({DEFAULT_FEEL_TEXT})
        </button>
      </div>
    </div>
  );
}

const DEFAULT_FEEL_TEXT = `${DEFAULT_FEEL.a.hz} Hz, ${DEFAULT_FEEL.a.shape} %`;

export function SceneFeelPanel(props: {
  device: CoyoteDevice;
  options: Readonly<Record<string, unknown>> | undefined;
  setOptions(o: Record<string, unknown> | undefined): void;
}) {
  const { device, options } = props;
  useFeel(device);
  const scene = sceneFeel(options);
  const deviceFeel = resolveFeel(device.deviceFeel());
  const custom = Object.keys(scene).length > 0;
  return (
    <div className="toysync-feel">
      <h4 className="toysync-h4">
        Pulse feel in this scene
        {custom && <span className="toysync-badge">custom</span>}
      </h4>
      <p className="toysync-muted toysync-small">
        For the channels no script channel drives. Empty = the device's feel (shown greyed, set on the devices page).
      </p>
      <FeelTable
        idBase={`toysync-scene-feel-${device.kind}`}
        value={(c, f) => scene[c]?.[f]}
        placeholder={(c, f) => deviceFeel[c][f]}
        onChange={(c, f, v) => props.setOptions(withSceneFeel(options, c, f, v))}
      />
      <div className="toysync-row">
        <button
          type="button"
          className="btn btn-secondary btn-sm toysync-btn"
          disabled={device.status().connection !== "connected" || device.calibration() === undefined}
          title="A short test pulse in this feel"
          onClick={() => device.test()}
        >
          Test
        </button>
        {custom && (
          <button
            type="button"
            className="btn btn-link btn-sm toysync-btn"
            onClick={() => {
              let o: Record<string, unknown> | undefined = options ? { ...options } : undefined;
              for (const c of CHANNELS) for (const f of FIELDS) o = withSceneFeel(o, c, f.field, undefined);
              props.setOptions(o);
            }}
          >
            Use the device's feel
          </button>
        )}
      </div>
    </div>
  );
}
