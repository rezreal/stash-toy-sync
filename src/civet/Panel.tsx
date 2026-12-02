// Civet panel on /toysync (props { device }): the pressure of the last
// minute as a line, scaled to what it did in that time, with its range in
// words. The current value is on the card itself.
import { pressureText } from "../devices/sensor.ts";
import type { SensorReading } from "../devices/types.ts";
import { HISTORY_MS, type CivetDevice } from "./device.ts";
import { pressureRange, traceScale } from "./trace.ts";

function draw(c: HTMLCanvasElement, readings: readonly SensorReading[]): void {
  const dpr = window.devicePixelRatio || 1;
  const w = c.clientWidth || 240;
  const h = c.clientHeight || 48;
  if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
  }
  const ctx = c.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const range = pressureRange(readings);
  if (!range) return;
  const { lo, span } = traceScale(range);
  const end = readings[readings.length - 1]!.at;
  ctx.strokeStyle = getComputedStyle(c).color;
  ctx.lineWidth = 1.5;
  ctx.lineJoin = "round";
  ctx.beginPath();
  readings.forEach((r, i) => {
    const x = w - ((end - r.at) / HISTORY_MS) * w;
    const y = h - 2 - ((r.pressure - lo) / span) * (h - 4);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();
}

export function CivetPanel(props: { device: CivetDevice }) {
  const { device } = props;
  const canvas = React.useRef<HTMLCanvasElement | null>(null);
  const [range, setRange] = React.useState(() => pressureRange(device.history()));
  const [connected, setConnected] = React.useState(() => device.status().connection === "connected");

  React.useEffect(() => {
    let lastText = 0;
    const paint = () => {
      if (canvas.current) draw(canvas.current, device.history());
    };
    paint();
    const offReading = device.onReading((r) => {
      paint();
      // the words follow once a second: they are read, not watched
      if (r.at - lastText < 1000) return;
      lastText = r.at;
      setRange(pressureRange(device.history()));
    });
    const offStatus = device.onStatus((s) => {
      const now = s.connection === "connected";
      setConnected(now);
      if (!now) {
        setRange(undefined);
        paint();
      }
    });
    return () => {
      offReading();
      offStatus();
    };
  }, [device]);

  if (!connected) {
    return <div className="toysync-muted toysync-small">Connect the sensor to see its pressure. It measures only; it never drives a device.</div>;
  }
  return (
    <div className="toysync-trace">
      <canvas ref={canvas} className="toysync-trace-line" aria-hidden="true" />
      <div className="toysync-muted toysync-small">
        {range ? `Last minute: ${pressureText(range.min)} to ${pressureText(range.max)}` : "Waiting for the first reading…"}
      </div>
    </div>
  );
}
