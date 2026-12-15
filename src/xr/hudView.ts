// What Toy Sync's panel in the headset shows (stash-webxr's stashXR.hud(): a
// canvas of ours shown as a quad). Like the bar under the player, as plain
// data: a pure layout from the state to a list of widgets, which is painted
// (paintHud) and hit-tested (hudHit) from the same list.
//
// - "full" (1200 x 480 px): each connected device (name, battery, live
//   output meter; a sensor its reading), edging's phase and density against
//   the threshold while armed, the messages the bar shows (calibrate first,
//   no sensor, no funscript, low battery, errors), and a large Stop.
// - "line" (1200 x 140 px): nothing is connected in a scene with a script:
//   devices are connected on the page, before entering VR (the Bluetooth
//   picker can't open inside an immersive session).
// - "none": nothing worth a panel (no device, not an interactive scene).
import type { DeviceEntry } from "../devices/manager.ts";
import { sensorText } from "../devices/sensor.ts";
import type { EdgingStatus } from "../edging/controller.ts";
import type { XRPalette } from "./contract.ts";
import { batteryLow, batteryWarnings, deviceMessages, gainNote, liveEntries, needingCalibration, pressureWarnings, scriptNote, type ScriptState } from "../player/view.ts";

export const HUD_W = 1200;
export const HUD_FULL_H = 480;
export const HUD_LINE_H = 140;
/** how wide the panel is, m (under a 3.2 m video screen; stash-webxr scales it beside the console) */
export const HUD_WIDTH_M = 1.4;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type Tone = "normal" | "muted" | "warn" | "error";

export type HudAction = "stop";

export type HudWidget =
  | { kind: "text"; rect: Rect; text: string; size: number; tone: Tone; align?: "left" | "center" | "right" }
  /** value 0..1; mark: a tick at that share (edging's threshold) */
  | { kind: "meter"; rect: Rect; value: number; tone: Tone; mark?: number }
  | { kind: "button"; rect: Rect; label: string; action: HudAction };

export type HudMode = "none" | "line" | "full";

export interface HudModel {
  mode: HudMode;
  width: number;
  height: number;
  widgets: HudWidget[];
}

export interface HudState {
  entries: readonly DeviceEntry[];
  edging?: EdgingStatus;
  gain: number;
  /** the scene the devices follow (the playback host's), if any */
  scene?: { interactive: boolean; scriptState: ScriptState };
}

const PAD = 24;
const ROW_Y0 = 80;
const ROW_H = 50;
export const MAX_ROWS = 4;
/** where the full-width lines (edging, messages) start: under the rows and the Stop button */
const LOWER_Y = ROW_Y0 + MAX_ROWS * ROW_H + 8;
const STOP: Rect = { x: HUD_W - PAD - 260, y: PAD, w: 260, h: LOWER_Y - 8 - PAD };
const ROWS_X1 = STOP.x - 24;
const LINE_H = 38;

/** the edging meter is full at this many times the threshold, so the threshold sits at 80 % */
export const EDGING_METER_SPAN = 1.25;

const clamp01 = (v: number | undefined) => (v === undefined || !Number.isFinite(v) ? 0 : Math.max(0, Math.min(1, v)));
const percent = (v: number) => `${Math.round(v * 100)} %`;

/** edging's line on the panel while it is armed; undefined while off */
export function edgingLine(s: EdgingStatus | undefined): { text: string; tone: Tone } | undefined {
  if (!s || !s.armed) return undefined;
  const video = s.rate === 0 ? ", video paused" : s.rate > 0 && s.rate < 1 ? `, video at ${percent(s.rate)}` : "";
  switch (s.phase) {
    case "no-sensor":
      return { text: "Edging: no sensor reading, every device is held", tone: "warn" };
    case "cooldown":
      return { text: `Edging: at the edge, holding${video}`, tone: "normal" };
    case "resuming":
      return { text: `Edging: coming back, output at ${percent(s.gain)}${video}`, tone: "normal" };
    default:
      return { text: `Edging: ${Math.round(s.density)} of ${s.threshold} per minute${video}`, tone: "normal" };
  }
}

/** the panel for this state */
export function hudModel(s: HudState): HudModel {
  const live = liveEntries(s.entries);
  const errors = s.entries.filter((e) => e.status.connection === "error" && e.status.message);
  if (live.length === 0 && errors.length === 0) {
    if (!s.scene?.interactive) return { mode: "none", width: HUD_W, height: HUD_FULL_H, widgets: [] };
    return {
      mode: "line",
      width: HUD_W,
      height: HUD_LINE_H,
      widgets: [
        { kind: "text", rect: { x: PAD, y: 16, w: HUD_W - 2 * PAD, h: 52 }, text: "Toy Sync: no device connected.", size: 40, tone: "normal", align: "center" },
        { kind: "text", rect: { x: PAD, y: 74, w: HUD_W - 2 * PAD, h: 48 }, text: "Connect devices on the page before entering VR.", size: 34, tone: "muted", align: "center" },
      ],
    };
  }

  const name = (e: DeviceEntry) => e.name;
  const out: HudWidget[] = [];
  const gain = gainNote(s.gain);
  out.push({ kind: "text", rect: { x: PAD, y: PAD, w: ROWS_X1 - PAD, h: 44 }, text: gain ? `Toy Sync · ${gain}` : "Toy Sync", size: 34, tone: "muted" });
  out.push({ kind: "button", rect: STOP, label: "Stop", action: "stop" });

  // one row per live device; the last row says how many more there are
  const shown = live.length > MAX_ROWS ? live.slice(0, MAX_ROWS - 1) : live;
  shown.forEach((e, i) => {
    const y = ROW_Y0 + i * ROW_H;
    const connecting = e.status.connection === "connecting";
    out.push({ kind: "text", rect: { x: PAD, y, w: 380, h: ROW_H - 8 }, text: connecting ? `${name(e)}: connecting…` : name(e), size: 34, tone: connecting ? "muted" : "normal" });
    if (connecting) return;
    if (e.status.battery !== undefined) {
      out.push({ kind: "text", rect: { x: 416, y, w: 110, h: ROW_H - 8 }, text: `${e.status.battery} %`, size: 30, tone: batteryLow(e.status) ? "warn" : "muted", align: "right" });
    }
    const mx = 546;
    const mw = ROWS_X1 - mx;
    if (e.status.sensor) {
      out.push({ kind: "text", rect: { x: mx, y, w: mw, h: ROW_H - 8 }, text: sensorText(e.status) ?? "– kPa", size: 34, tone: "normal" });
      return;
    }
    const o = e.status.output;
    if (o && o.b !== undefined) {
      out.push({ kind: "meter", rect: { x: mx, y: y + 6, w: mw, h: 16 }, value: clamp01(o.a), tone: "normal" });
      out.push({ kind: "meter", rect: { x: mx, y: y + 28, w: mw, h: 16 }, value: clamp01(o.b), tone: "normal" });
    } else {
      out.push({ kind: "meter", rect: { x: mx, y: y + 10, w: mw, h: 26 }, value: clamp01(o?.a), tone: "normal" });
    }
  });
  if (live.length > MAX_ROWS) {
    const y = ROW_Y0 + (MAX_ROWS - 1) * ROW_H;
    out.push({ kind: "text", rect: { x: PAD, y, w: ROWS_X1 - PAD, h: ROW_H - 8 }, text: `+ ${live.length - shown.length} more`, size: 30, tone: "muted" });
  }

  // below: edging, then messages, as many as fit
  let y = LOWER_Y;
  const bottom = HUD_FULL_H - PAD;
  const edging = edgingLine(s.edging);
  if (edging && s.edging) {
    out.push({ kind: "text", rect: { x: PAD, y, w: HUD_W - 2 * PAD, h: LINE_H - 4 }, text: edging.text, size: 32, tone: edging.tone });
    y += LINE_H;
    const share = s.edging.threshold > 0 ? s.edging.density / (s.edging.threshold * EDGING_METER_SPAN) : 0;
    out.push({ kind: "meter", rect: { x: PAD, y, w: HUD_W - 2 * PAD, h: 18 }, value: clamp01(share), tone: s.edging.phase === "running" ? "normal" : "warn", mark: 1 / EDGING_METER_SPAN });
    y += 30;
  }
  const messages: { text: string; tone: Tone }[] = [];
  const calibrate = needingCalibration(s.entries);
  if (calibrate) messages.push({ text: `${name(calibrate)}: calibrate it on the page first`, tone: "warn" });
  for (const m of deviceMessages(s.entries, name)) messages.push({ text: m.text, tone: m.error ? "error" : "muted" });
  // "loading" also while a VR scene's details are still on their way (not known to be interactive yet)
  const note = !s.scene ? undefined : s.scene.scriptState === "loading" ? "Loading the funscript…" : scriptNote(s.scene.interactive, s.scene.scriptState);
  if (note) messages.push({ text: note, tone: "muted" });
  for (const text of [...pressureWarnings(s.entries, name), ...batteryWarnings(s.entries, name)]) messages.push({ text, tone: "warn" });
  for (const m of messages) {
    if (y + LINE_H > bottom + 4) break;
    out.push({ kind: "text", rect: { x: PAD, y, w: HUD_W - 2 * PAD, h: LINE_H - 4 }, text: m.text, size: 30, tone: m.tone });
    y += LINE_H;
  }
  return { mode: "full", width: HUD_W, height: HUD_FULL_H, widgets: out };
}

/** the action under canvas px (x, y), if any */
export function hudHit(widgets: readonly HudWidget[], x: number, y: number): HudAction | undefined {
  for (const w of widgets) {
    if (w.kind !== "button") continue;
    const r = w.rect;
    if (x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h) return w.action;
  }
  return undefined;
}

/** the parts of CanvasRenderingContext2D the painter uses */
export interface CanvasLike {
  fillStyle: unknown;
  strokeStyle: unknown;
  lineWidth: number;
  font: string;
  textAlign: string;
  textBaseline: string;
  clearRect(x: number, y: number, w: number, h: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  strokeRect(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number): void;
  measureText(text: string): { width: number };
}

/** what the panel is painted with */
export interface HudColors {
  /** the card (painted at 0.9 opacity) */
  card: string;
  edge: string;
  text: Record<Tone, string>;
  meter: Record<Tone, string>;
}

/** Toy Sync's own: a dark card with a cyan rim */
export const DEFAULT_HUD_COLORS: HudColors = {
  card: "#0e141a",
  edge: "#4cc9f0",
  text: { normal: "#f2f5f7", muted: "#a9b4bd", warn: "#ffc857", error: "#ff6b6b" },
  meter: { normal: "#4cc9f0", muted: "#7d8a94", warn: "#ffb020", error: "#ff6b6b" },
};

const HEX = /^#[0-9a-f]{6}$/i;

/**
 * The panel in the colors of stash-webxr's console (its palette(), already
 * readable on its surface), so it looks like part of it; Toy Sync's own
 * colors when there is no palette or it is incomplete. Warnings keep their
 * amber, darker on a light console; Stop stays red on every palette.
 */
export function hudColors(p: XRPalette | null | undefined): HudColors {
  if (!p) return DEFAULT_HUD_COLORS;
  const { surface, edge, text, muted, accent, error } = p;
  if (![surface, edge, text, muted, accent, error].every((c) => typeof c === "string" && HEX.test(c))) return DEFAULT_HUD_COLORS;
  const light = p.dark === false;
  return {
    card: surface!,
    edge: edge!,
    text: { normal: text!, muted: muted!, warn: light ? "#8a5a00" : "#ffc857", error: error! },
    meter: { normal: accent!, muted: muted!, warn: light ? "#b07400" : "#ffb020", error: error! },
  };
}

function rgba(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

/** text cut with … to fit `max` px */
export function fitText(ctx: Pick<CanvasLike, "measureText">, text: string, max: number): string {
  if (ctx.measureText(text).width <= max) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(`${text.slice(0, mid)}…`).width <= max) lo = mid;
    else hi = mid - 1;
  }
  return `${text.slice(0, lo).trimEnd()}…`;
}

/** paints the model onto a canvas of model.width x model.height */
export function paintHud(ctx: CanvasLike, m: HudModel, colors: HudColors = DEFAULT_HUD_COLORS): void {
  ctx.clearRect(0, 0, m.width, m.height);
  if (m.mode === "none") return;
  // a slightly transparent card
  ctx.fillStyle = rgba(colors.card, 0.9);
  ctx.fillRect(0, 0, m.width, m.height);
  ctx.strokeStyle = rgba(colors.edge, 0.8);
  ctx.lineWidth = 3;
  ctx.strokeRect(1.5, 1.5, m.width - 3, m.height - 3);
  ctx.textBaseline = "middle";
  for (const w of m.widgets) {
    const r = w.rect;
    if (w.kind === "text") {
      ctx.font = `${w.size}px system-ui, sans-serif`;
      ctx.fillStyle = colors.text[w.tone];
      const align = w.align ?? "left";
      ctx.textAlign = align;
      const x = align === "center" ? r.x + r.w / 2 : align === "right" ? r.x + r.w : r.x;
      ctx.fillText(fitText(ctx, w.text, r.w), x, r.y + r.h / 2);
    } else if (w.kind === "meter") {
      ctx.fillStyle = rgba(colors.text.normal, 0.14);
      ctx.fillRect(r.x, r.y, r.w, r.h);
      ctx.fillStyle = colors.meter[w.tone];
      ctx.fillRect(r.x, r.y, Math.round(r.w * clamp01(w.value)), r.h);
      if (w.mark !== undefined) {
        ctx.fillStyle = colors.text.normal;
        ctx.fillRect(r.x + Math.round(r.w * clamp01(w.mark)) - 2, r.y - 4, 4, r.h + 8);
      }
    } else {
      ctx.fillStyle = "#d62839";
      ctx.fillRect(r.x, r.y, r.w, r.h);
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 4;
      ctx.strokeRect(r.x + 2, r.y + 2, r.w - 4, r.h - 4);
      ctx.font = "bold 72px system-ui, sans-serif";
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.fillText(w.label, r.x + r.w / 2, r.y + r.h / 2);
    }
  }
}
