// The device menu in stash's navbar: an icon with a status dot (grey: nothing
// connected, green: connected, glowing: outputting) that opens a panel with
// the devices the user added, by name (Connect / Disconnect, the driver's own
// actions), Stop all, and links to the devices and calibration pages. Devices
// are added on the devices page; the panel scrolls when they don't fit.
//
// A disclosure (button + panel), not an ARIA menu: the panel mixes buttons
// and links. Escape or a click outside closes it and returns focus to the
// button; opening it focuses its first control. The panel is placed in the
// viewport (position: fixed) under the button, so it is always whole on screen
// on a phone too, and scrolls when the devices don't fit.
import type { DeviceEntry } from "../devices/manager.ts";
import type { DeviceAction } from "../devices/types.ts";
import { CALIBRATE_ROUTE, DEVICES_ROUTE } from "../pages/links.ts";
import { connectionText } from "../pages/devicesView.ts";
import { getRuntime, type Runtime } from "../runtime.ts";
import { navDot, navPanelBox, navTitle, type NavPanelBox } from "../scene/view.ts";
import { useDeviceEntries } from "../ui/hooks.ts";
import { pluginApi } from "../ui/pluginApi.ts";

const PANEL_ID = "toysync-nav-panel";

function WaveIcon() {
  return (
    <svg className="toysync-nav-icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">
      <path
        d="M2 12h3l2-6 3 12 3-9 2 5 2-2h5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function safeActions(rt: Runtime, instanceId: string): readonly DeviceAction[] {
  const d = rt.manager.device(instanceId);
  try {
    return d?.actions?.() ?? [];
  } catch (err) {
    console.error(`[toysync] ${instanceId} actions failed`, err);
    return [];
  }
}

export function NavMenu() {
  const { Link } = pluginApi().libraries.ReactRouterDOM;
  const rt = getRuntime();
  const entries = useDeviceEntries(rt.manager);
  const [open, setOpen] = React.useState(false);
  const [box, setBox] = React.useState<NavPanelBox | null>(null);
  const button = React.useRef<HTMLButtonElement | null>(null);
  const panel = React.useRef<HTMLDivElement | null>(null);
  const dot = navDot(entries.map((e) => e.status));
  const connected = entries.filter((e) => e.status.connection === "connected").length;
  const added = entries.filter((e) => e.added);

  const close = React.useCallback((focusButton: boolean) => {
    setOpen(false);
    if (focusButton) button.current?.focus();
  }, []);

  React.useEffect(() => {
    if (!open) return;
    const place = () => {
      const r = button.current?.getBoundingClientRect();
      if (!r) return;
      const vv = window.visualViewport;
      setBox(navPanelBox(r, document.documentElement.clientWidth || window.innerWidth, vv?.height ?? window.innerHeight));
    };
    place();
    window.addEventListener("resize", place);
    window.visualViewport?.addEventListener("resize", place);
    return () => {
      window.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("resize", place);
    };
  }, [open]);

  React.useEffect(() => {
    if (!open) return;
    panel.current?.querySelector<HTMLElement>("button, a[href]")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        close(true);
      }
    };
    const onPointer = (e: MouseEvent) => {
      const t = e.target as Node | null;
      if (t && (panel.current?.contains(t) || button.current?.contains(t))) return;
      close(false);
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("mousedown", onPointer, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("mousedown", onPointer, true);
    };
  }, [open, close]);

  const stopAll = () => {
    // like Stop under the player: output 0 everywhere and disconnect, so the next tick can't start it again
    rt.engine.stop();
    rt.manager.stopAll();
    rt.manager.disconnectAll();
  };

  return (
    <div className="toysync-nav">
      <button
        ref={button}
        type="button"
        className="btn minimal toysync-nav-toggle"
        aria-expanded={open}
        aria-controls={PANEL_ID}
        aria-label={navTitle(dot, connected)}
        title={navTitle(dot, connected)}
        onClick={() => setOpen((o) => !o)}
      >
        <WaveIcon />
        <span className={`toysync-nav-dot toysync-nav-dot-${dot}`} aria-hidden="true" />
      </button>
      {open && (
        <div
          ref={panel}
          id={PANEL_ID}
          className="toysync-nav-panel"
          role="group"
          aria-label="Toy Sync devices"
          style={box ? { top: `${box.top}px`, right: `${box.right}px`, width: `${box.width}px`, maxHeight: `${box.maxHeight}px` } : undefined}
        >
          <div className="toysync-nav-title">Toy Sync</div>
          {added.length === 0 && (
            <div className="toysync-muted toysync-nav-empty">
              No devices yet.{" "}
              <Link to={DEVICES_ROUTE} className="toysync-nav-link" onClick={() => close(false)}>
                Add one
              </Link>
            </div>
          )}
          <ul className="toysync-nav-devices">
            {added.map((e) => (
              <NavDevice key={e.instanceId} rt={rt} entry={e} />
            ))}
          </ul>
          <div className="toysync-row">
            <button type="button" className="btn btn-danger btn-sm toysync-btn" title="Outputs 0 and disconnects every device" onClick={stopAll}>
              Stop all
            </button>
          </div>
          <div className="toysync-row">
            <Link to={DEVICES_ROUTE} className="toysync-nav-link" onClick={() => close(false)}>
              Devices &amp; settings
            </Link>
            <Link to={CALIBRATE_ROUTE} className="toysync-nav-link" onClick={() => close(false)}>
              Calibrate
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}

function NavDevice(props: { rt: Runtime; entry: DeviceEntry }) {
  const { rt, entry } = props;
  const { instanceId, status } = entry;
  const label = entry.name;
  const busy = status.connection === "connected" || status.connection === "connecting";
  const actions = safeActions(rt, instanceId);
  return (
    <li className="toysync-nav-device">
      <div className="toysync-row">
        <span className={`toysync-nav-dot toysync-nav-dot-${status.connection === "connected" ? "connected" : "off"}`} aria-hidden="true" />
        <span className="toysync-grow">
          {label}
          <span className="toysync-muted toysync-small">
            {status.device && status.device !== label ? ` · ${status.device}` : ""} · {connectionText(status)}
          </span>
        </span>
        {busy ? (
          <button type="button" className="btn btn-secondary btn-sm toysync-btn" aria-label={`Disconnect ${label}`} onClick={() => rt.manager.disconnect(instanceId)}>
            Disconnect
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-primary btn-sm toysync-btn"
            aria-label={`Connect ${label}`}
            // the click is the user gesture the Bluetooth / serial picker needs
            onClick={() => void rt.manager.connect(instanceId)}
          >
            Connect
          </button>
        )}
      </div>
      {actions.length > 0 && (
        <div className="toysync-row toysync-nav-actions">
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
        </div>
      )}
      {status.message && status.connection === "error" && <div className="toysync-message toysync-error">{status.message}</div>}
    </li>
  );
}
