// The Shockspot's settings:
// - SettingsPanel on /toysync (props { device }): machine size, the entry
//   point (typed, or found by Find entry point), the depth beyond it, top
//   speed, softness, easing in, whether the machine lies flat, which end of
//   the script is deep, and a Test stroke. A depth that doesn't fit beyond the
//   entry point is pointed out.
// - SceneSoftnessPanel on the scene tab (props { device, options, setOptions }):
//   this scene's softness; empty uses the device's.
import {
  MAX_EASE_IN_S,
  MAX_SPEED_LIMIT,
  MIN_SPEED_SETTING,
  reachWarning,
  readSoftness,
  STROKE_SIZES,
  type ShockspotSettings,
} from "./motion.ts";
import type { ShockspotDevice } from "./device.ts";

function useDevice(device: ShockspotDevice): void {
  const [, bump] = React.useState(0);
  React.useEffect(() => {
    const a = device.onChange(() => bump((n) => n + 1));
    const b = device.onStatus(() => bump((n) => n + 1));
    return () => {
      a();
      b();
    };
  }, [device]);
}

/** a number field that keeps what is typed until it reads as a number; empty = unset when a placeholder is given */
function NumberField(props: {
  id: string;
  label: string;
  value: number | undefined;
  placeholder?: number;
  min: number;
  max: number;
  step?: number;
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
      step={props.step ?? 1}
      aria-label={props.label}
      placeholder={props.placeholder === undefined ? undefined : String(props.placeholder)}
      className="form-control form-control-sm toysync-num toysync-num-wide"
      value={draft}
      onChange={(e) => {
        const raw = e.target.value;
        setDraft(raw);
        if (raw.trim() === "") {
          if (props.placeholder !== undefined) props.onChange(undefined);
          return;
        }
        const v = Number(raw);
        if (Number.isFinite(v)) props.onChange(v);
      }}
      onBlur={() => setDraft(shown)}
    />
  );
}

function Row(props: { label: string; htmlFor: string; hint?: string; children?: unknown }) {
  return (
    <div className="toysync-row">
      <label htmlFor={props.htmlFor} className="mb-0 toysync-shockspot-label">
        {props.label}
      </label>
      {props.children as never}
      {props.hint && <span className="toysync-muted toysync-small">{props.hint}</span>}
    </div>
  );
}

export function SettingsPanel(props: { device: ShockspotDevice }) {
  const { device } = props;
  useDevice(device);
  const s = device.settings();
  const id = (k: string) => `toysync-shockspot-${k}`;
  const set = (patch: Partial<ShockspotSettings>) => device.setSettings(patch);
  const connected = device.status().connection === "connected";
  const probe = device.probe();
  const probing = probe.phase === "running";
  const warning = reachWarning(s);
  const [error, setError] = React.useState<string | undefined>(undefined);

  const find = () => {
    setError(undefined);
    device.findEntryPoint().catch((e: unknown) => setError(String((e as Error)?.message ?? e)));
  };

  return (
    <div className="toysync-feel toysync-shockspot">
      <h4 className="toysync-h4">Machine</h4>
      <Row label="Size" htmlFor={id("size")}>
        <select
          id={id("size")}
          className="form-control form-control-sm toysync-select"
          value={String(s.strokeMm)}
          onChange={(e) => set({ strokeMm: Number(e.target.value) })}
        >
          {STROKE_SIZES.map((z) => (
            <option key={z.mm} value={String(z.mm)}>
              {z.label}
            </option>
          ))}
        </select>
      </Row>

      <h4 className="toysync-h4">Stroke</h4>
      <p className="toysync-muted toysync-small">
        The script moves between the entry point and the depth beyond it. Find entry point retracts the machine, then
        moves it forward in small steps and lets go for a moment at each one: where it springs back, it touches. Keep
        clear of the machine while it searches.
      </p>
      <Row label="Entry point (mm)" htmlFor={id("origin")} hint="from the fully retracted position">
        <NumberField id={id("origin")} label="Entry point (mm)" value={s.originMm} min={0} max={s.strokeMm} step={0.5} onChange={(v) => v !== undefined && set({ originMm: v })} />
        {probing ? (
          <button type="button" className="btn btn-danger btn-sm toysync-btn" onClick={() => device.cancelProbe()}>
            Stop search
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-secondary btn-sm toysync-btn"
            disabled={!connected}
            title={connected ? "Moves the machine to find where it touches" : "Connect the machine first"}
            onClick={find}
          >
            Find entry point
          </button>
        )}
      </Row>
      {probe.message && (
        <div className={`toysync-message${probe.phase === "failed" ? " toysync-error" : ""}`} role="status">
          {probe.message}
        </div>
      )}
      {error && probe.phase !== "failed" && <div className="toysync-message toysync-error">{error}</div>}
      <Row label="Depth (mm)" htmlFor={id("depth")} hint="how far beyond the entry point the script goes">
        <NumberField id={id("depth")} label="Depth (mm)" value={s.depthMm} min={1} max={s.strokeMm} onChange={(v) => v !== undefined && set({ depthMm: v })} />
      </Row>
      {warning && (
        <div className="toysync-message toysync-error" role="alert">
          {warning}
        </div>
      )}
      <Row label="Deepest at" htmlFor={id("deep")}>
        <select
          id={id("deep")}
          className="form-control form-control-sm toysync-select"
          value={s.deepAt}
          onChange={(e) => set({ deepAt: e.target.value === "top" ? "top" : "bottom" })}
        >
          <option value="bottom">Script bottom (0)</option>
          <option value="top">Script top (100)</option>
        </select>
      </Row>

      <h4 className="toysync-h4">Motion</h4>
      <Row label="Top speed (mm/s)" htmlFor={id("speed")}>
        <NumberField id={id("speed")} label="Top speed (mm/s)" value={s.maxSpeed} min={MIN_SPEED_SETTING} max={MAX_SPEED_LIMIT} step={10} onChange={(v) => v !== undefined && set({ maxSpeed: v })} />
      </Row>
      <Row label="Softness (%)" htmlFor={id("soft")} hint="0 = snappy turns, 100 = soft; used when no script channel and no scene sets it">
        <NumberField id={id("soft")} label="Softness (%)" value={s.softness} min={0} max={100} step={5} onChange={(v) => v !== undefined && set({ softness: v })} />
      </Row>
      <Row label="Ease in (s)" htmlFor={id("ease")} hint="after a pause or a jump: starts soft and slow, full strokes after this long; 0 = off">
        <NumberField id={id("ease")} label="Ease in (s)" value={s.easeInS} min={0} max={MAX_EASE_IN_S} step={0.5} onChange={(v) => v !== undefined && set({ easeInS: v })} />
      </Row>
      <div className="toysync-row">
        <label className="mb-0">
          <input type="checkbox" checked={s.liesFlat} onChange={(e) => set({ liesFlat: e.target.checked })} /> The
          machine lies flat
        </label>
        <span className="toysync-muted toysync-small">
          On pause it lets go (servo off, brake released) so the rod gives way, and the entry point search releases
          the brake. Turn off when it stands upright: the rod would drop.
        </span>
      </div>
      <div className="toysync-row">
        <button
          type="button"
          className="btn btn-secondary btn-sm toysync-btn"
          disabled={!connected || probing}
          title="One slow stroke from the entry point to the depth and back"
          onClick={() => device.test()}
        >
          Test stroke
        </button>
      </div>
    </div>
  );
}

export function SceneSoftnessPanel(props: {
  device: ShockspotDevice;
  options: Readonly<Record<string, unknown>> | undefined;
  setOptions(o: Record<string, unknown> | undefined): void;
}) {
  const { device, options } = props;
  useDevice(device);
  const value = readSoftness(options?.softness);
  const setSoftness = (v: number | undefined) => {
    const next: Record<string, unknown> = { ...(options ?? {}) };
    if (v === undefined) delete next.softness;
    else next.softness = readSoftness(v);
    props.setOptions(Object.keys(next).length ? next : undefined);
  };
  const fieldId = `toysync-scene-softness-${device.kind}`;
  return (
    <div className="toysync-feel">
      <h4 className="toysync-h4">
        Softness in this scene
        {value !== undefined && <span className="toysync-badge">custom</span>}
      </h4>
      <p className="toysync-muted toysync-small">
        Used when no script channel is mapped to Softness. Empty = the device's ({device.settings().softness} %, set on
        the devices page). 0 = snappy turns, 100 = soft.
      </p>
      <div className="toysync-row">
        <label htmlFor={fieldId} className="mb-0">
          Softness (%)
        </label>
        <NumberField id={fieldId} label="Softness in this scene (%)" value={value} placeholder={device.settings().softness} min={0} max={100} step={5} onChange={setSoftness} />
        <button
          type="button"
          className="btn btn-secondary btn-sm toysync-btn"
          disabled={device.status().connection !== "connected"}
          title="One slow stroke at this softness"
          onClick={() => device.test()}
        >
          Test stroke
        </button>
        {value !== undefined && (
          <button type="button" className="btn btn-link btn-sm toysync-btn" onClick={() => setSoftness(undefined)}>
            Use the device's softness
          </button>
        )}
      </div>
    </div>
  );
}
