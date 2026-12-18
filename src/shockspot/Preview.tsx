// The Shockspot's preview on the scene tab (props { device, program }): a 3D
// view of the machine (view3d/, three.js, loaded when first opened) and under
// it a timeline of the script ahead and the rod's path behind. With a machine
// connected it mirrors the machine; without one the device simulates it
// (device.simulate) with the same moves, softness, easing and pauses. The
// open/closed choice is remembered per browser.
//
// Cost: the 3D view draws only when the rod moved or the view was dragged;
// the timeline redraws at most 20 times a second while the picture changes.
// Nothing runs while the preview is closed or the tab is hidden.
import type { DeviceProgram } from "../devices/types.ts";
import type { ShockspotDevice } from "./device.ts";
import { reach } from "./motion.ts";
import { scriptSeries, timelineBand, TIMELINE_AFTER_MS, TIMELINE_BEFORE_MS } from "./timeline.ts";
import { loadShockspotView } from "./view3d/loader.ts";
import type { ShockspotView } from "./view3d/scene.ts";

const OPEN_KEY = "toysync.shockspot.previewOpen";
const TIMELINE_MIN_MS = 50;

function readOpen(): boolean {
  try {
    return globalThis.localStorage?.getItem(OPEN_KEY) === "1";
  } catch {
    return false;
  }
}
function writeOpen(on: boolean): void {
  try {
    globalThis.localStorage?.setItem(OPEN_KEY, on ? "1" : "0");
  } catch {
    // not remembered
  }
}

const css = (name: string, fallback: string) => {
  try {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
  } catch {
    return fallback;
  }
};

function drawTimeline(
  canvas: HTMLCanvasElement,
  device: ShockspotDevice,
  program: DeviceProgram | null | undefined,
  history: { at: number; mm: number }[],
  now: number,
): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const dpr = Math.min(2, globalThis.devicePixelRatio || 1);
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const s = device.settings();
  const pos = device.position();
  const r = reach(s);
  const band = timelineBand(s, pos.mm);
  const span = TIMELINE_BEFORE_MS + TIMELINE_AFTER_MS;
  const x = (dt: number) => ((dt + TIMELINE_BEFORE_MS) / span) * w;
  const y = (mm: number) => 6 + ((mm - band.topMm) / (band.bottomMm - band.topMm)) * (h - 12);
  const hline = (mm: number, color: string, dash: number[]) => {
    ctx.strokeStyle = color;
    ctx.setLineDash(dash);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, y(mm));
    ctx.lineTo(w, y(mm));
    ctx.stroke();
  };
  // the band the script may use, what fits and what doesn't
  ctx.fillStyle = "rgba(240, 163, 60, 0.08)";
  ctx.fillRect(0, y(s.originMm), w, y(r.farMm) - y(s.originMm));
  if (r.short) {
    ctx.fillStyle = "rgba(229, 72, 77, 0.18)";
    ctx.fillRect(0, y(r.farMm), w, y(s.originMm + s.depthMm) - y(r.farMm));
  }
  hline(s.originMm, "#3ec27a", [4, 3]);
  hline(r.farMm, "#f0a33c", [4, 3]);
  ctx.setLineDash([]);
  // now
  ctx.strokeStyle = "rgba(255,255,255,0.35)";
  ctx.beginPath();
  ctx.moveTo(x(0), 0);
  ctx.lineTo(x(0), h);
  ctx.stroke();
  // the script
  const t = program?.clock.scriptMs();
  const series = t === undefined ? [] : scriptSeries(device.points(), t, s);
  if (series.length) {
    ctx.strokeStyle = "rgba(255,255,255,0.45)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    series.forEach((p, i) => (i ? ctx.lineTo(x(p.dt), y(p.mm)) : ctx.moveTo(x(p.dt), y(p.mm))));
    ctx.stroke();
  }
  // where the rod went
  if (history.length > 1) {
    ctx.strokeStyle = pos.grip === "held" ? css("--primary", "#5aa9ff") : "#5aa9ff";
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    history.forEach((p, i) => (i ? ctx.lineTo(x(p.at - now), y(p.mm)) : ctx.moveTo(x(p.at - now), y(p.mm))));
    ctx.stroke();
  }
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.arc(x(0), y(pos.mm), 3.5, 0, Math.PI * 2);
  ctx.fill();
}

function Preview3D(props: { device: ShockspotDevice; program?: DeviceProgram | null }) {
  const { device } = props;
  const viewRef = React.useRef<HTMLDivElement | null>(null);
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const programRef = React.useRef(props.program);
  programRef.current = props.program;
  const [state, setState] = React.useState<{ phase: "loading" | "ready" | "error"; error?: string }>({ phase: "loading" });
  const [badge, setBadge] = React.useState("");

  React.useEffect(() => {
    let view: ShockspotView | null = null;
    let cancelled = false;
    let raf = 0;
    let lastTimeline = -Infinity;
    let lastKey = "";
    const history: { at: number; mm: number }[] = [];
    device.simulate(true);
    loadShockspotView()
      .then((m) => {
        if (cancelled || !viewRef.current) return;
        view = m.createShockspotView(viewRef.current);
        setState({ phase: "ready" });
      })
      .catch((e: unknown) => {
        if (!cancelled) setState({ phase: "error", error: e instanceof Error ? e.message : String(e) });
      });
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const now = performance.now();
      const s = device.settings();
      const pos = device.position();
      const r = reach(s);
      view?.update({
        strokeMm: s.strokeMm,
        rodMm: pos.mm,
        originMm: s.originMm,
        farMm: r.farMm,
        wantFarMm: s.originMm + s.depthMm,
        limitMm: s.strokeMm - 3,
        loose: pos.grip !== "held",
        motorOn: pos.motorOn,
      });
      const prev = history[history.length - 1];
      if (!prev || now - prev.at >= 15) history.push({ at: now, mm: pos.mm });
      while (history.length && now - history[0]!.at > TIMELINE_BEFORE_MS + 200) history.shift();
      const playing = !!programRef.current?.clock.playing();
      const key = `${Math.round(pos.mm * 10)}|${JSON.stringify(s)}|${playing}|${pos.grip}`;
      if (canvasRef.current && (key !== lastKey || playing) && now - lastTimeline >= TIMELINE_MIN_MS) {
        lastKey = key;
        lastTimeline = now;
        drawTimeline(canvasRef.current, device, programRef.current, history, now);
      }
      const b = pos.grip === "free" ? "Let go" : pos.grip !== "held" ? "…" : playing && pos.ease < 1 ? `Easing in ${Math.round(pos.ease * 100)} %` : "";
      setBadge((old) => (old === b ? old : b));
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      view?.destroy();
      device.simulate(false);
    };
  }, [device]);

  return (
    <div className="toysync-ss-preview">
      <div className="toysync-ss-view">
        <div ref={viewRef} className="toysync-ss-canvas" />
        {state.phase === "loading" && <div className="toysync-ss-msg">Loading 3D view…</div>}
        {state.phase === "error" && <div className="toysync-ss-msg toysync-error">{state.error}</div>}
        {badge && <span className="toysync-ss-badge">{badge}</span>}
        <div className="toysync-ss-legend">
          <span className="toysync-ss-key toysync-ss-entry">entry point</span>
          <span className="toysync-ss-key toysync-ss-depth">depth</span>
          <span className="toysync-ss-key toysync-ss-out">not reachable</span>
          <span className="toysync-ss-key toysync-ss-motor">motor on</span>
        </div>
      </div>
      <canvas ref={canvasRef} className="toysync-ss-timeline" aria-label="The script ahead and the rod's path" />
    </div>
  );
}

export function ShockspotPreview(props: { device: ShockspotDevice; program?: DeviceProgram | null }) {
  const { device } = props;
  const [open, setOpen] = React.useState(readOpen);
  const [, bump] = React.useState(0);
  React.useEffect(() => device.onStatus(() => bump((n) => n + 1)), [device]);
  const connected = device.status().connection === "connected";
  const toggle = () => {
    const v = !open;
    setOpen(v);
    writeOpen(v);
  };
  return (
    <div className="toysync-ss">
      <div className="toysync-row">
        <button type="button" className="btn btn-secondary btn-sm" onClick={toggle}>
          {open ? "Hide 3D preview" : "Show 3D preview"}
        </button>
        {open && (
          <span className="toysync-muted toysync-small">
            {connected
              ? "Mirrors the machine. Drag to rotate, scroll to zoom."
              : "No machine connected: the preview simulates it with your settings. Drag to rotate, scroll to zoom."}
          </span>
        )}
      </div>
      {open && <Preview3D device={device} program={props.program ?? null} />}
    </div>
  );
}
