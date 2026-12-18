// Where the Shockspot goes and how: its settings, the stroke between the
// entry point and the chosen depth, softness as acceleration, and the speed
// that lets a trapezoid move arrive on time. Pure.
//
// - Positions are mm from home (0 = fully retracted). The script moves
//   between the entry point (originMm, found by Find entry point or typed)
//   and originMm + depthMm. Nothing goes closer than HARD_STOP_MARGIN_MM to
//   the far end of the stroke (driving into the end stop trips an alarm).
// - Which end of the script is deep: deepAt "bottom" (default) puts script
//   position 0 at full depth, as in a POV video where 0 is all the way in;
//   "top" puts 100 there.
// - The controller only moves in trapezoids (constant acceleration, cruise,
//   constant deceleration). Softness picks the acceleration: 0 % = 0.5 G
//   (snappy), 100 % = 0.05 G (soft), log-scaled in between. For a move that
//   must take T ms the speed is chosen so that accelerating, cruising and
//   braking at that acceleration takes exactly T; when even that can't cover
//   the distance (too soft or too fast for the stroke), the move is
//   shortened to what fits instead of arriving late.
// - Easing in: after a pause, a seek or a reset the machine starts out soft
//   and slow (EASE_START_SOFTNESS, EASE_START_SPEED) and reaches the set
//   softness and top speed over easeInS seconds. Soft moves that can't
//   cover a stroke in time are shortened, so the strokes grow from small to
//   full while staying on the script's beat.

export const HARD_STOP_MARGIN_MM = 3;
/** the stroke lengths the Shockspot comes in, mm (8 and 12 inch; the actuator family has others, the machine doesn't) */
export const STROKE_SIZES: readonly { mm: number; label: string }[] = Object.freeze([
  { mm: 200, label: "8 in (200 mm)" },
  { mm: 300, label: "12 in (300 mm)" },
]);
export const ACCEL_HARD_G = 0.5;
export const ACCEL_SOFT_G = 0.05;
export const MAX_SPEED_LIMIT = 500;
export const MIN_SPEED_SETTING = 10;
/** easing in starts at this softness and speed */
export const EASE_START_SOFTNESS = 100;
export const EASE_START_SPEED = 50;
export const MAX_EASE_IN_S = 10;
const G_MM_S2 = 9806.65;

export type DeepAt = "bottom" | "top";

export interface ShockspotSettings {
  /** stroke of the machine, mm (one of STROKE_SIZES) */
  strokeMm: number;
  /** the entry point, mm from home */
  originMm: number;
  /** how far beyond the entry point the script may go, mm */
  depthMm: number;
  /** the fastest the script may move, mm/s */
  maxSpeed: number;
  /** 0 (snappy) .. 100 (soft), where no script channel and no scene sets it */
  softness: number;
  deepAt: DeepAt;
  /**
   * the machine lies flat: a pause lets go (servo off, holding brake released)
   * and the entry point search releases the brake; off for an upright machine,
   * whose rod would drop
   */
  liesFlat: boolean;
  /** seconds to ease in after a pause, a seek or a reset; 0 = off */
  easeInS: number;
}

export const DEFAULT_SETTINGS: ShockspotSettings = Object.freeze({
  strokeMm: 200,
  originMm: 0,
  depthMm: 100,
  maxSpeed: 300,
  softness: 50,
  deepAt: "bottom",
  liesFlat: true,
  easeInS: 2.5,
});

const num = (v: unknown): number | undefined => {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : undefined;
};
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const round1 = (v: number) => Math.round(v * 10) / 10;

/** stored settings, leniently: unknown or broken fields get their default */
export function normalizeSettings(raw: unknown): ShockspotSettings {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const d = DEFAULT_SETTINGS;
  const stroke = num(o.strokeMm);
  const strokeMm = STROKE_SIZES.some((s) => s.mm === stroke) ? stroke! : d.strokeMm;
  const usable = strokeMm - HARD_STOP_MARGIN_MM;
  const originMm = round1(clamp(num(o.originMm) ?? d.originMm, 0, usable));
  const depthMm = round1(clamp(num(o.depthMm) ?? d.depthMm, 1, strokeMm));
  return {
    strokeMm,
    originMm,
    depthMm,
    maxSpeed: Math.round(clamp(num(o.maxSpeed) ?? d.maxSpeed, MIN_SPEED_SETTING, MAX_SPEED_LIMIT)),
    softness: Math.round(clamp(num(o.softness) ?? d.softness, 0, 100)),
    deepAt: o.deepAt === "top" ? "top" : "bottom",
    // probeReleasesBrake: the name before it also covered the pause
    liesFlat: typeof o.liesFlat === "boolean" ? o.liesFlat : typeof o.probeReleasesBrake === "boolean" ? o.probeReleasesBrake : d.liesFlat,
    easeInS: round1(clamp(num(o.easeInS) ?? d.easeInS, 0, MAX_EASE_IN_S)),
  };
}

/** a softness 0..100 from a field, a scene option or a stored value; undefined when it isn't one */
export function readSoftness(raw: unknown): number | undefined {
  const n = num(raw);
  return n === undefined ? undefined : Math.round(clamp(n, 0, 100));
}

export interface Reach {
  /** the deepest point the script reaches, mm from home */
  farMm: number;
  /** the depth actually used beyond the entry point, mm */
  depthMm: number;
  /** the chosen depth doesn't fit: entry point + depth runs past the end of the stroke */
  short: boolean;
}

/** how far the script can go with these settings */
export function reach(s: ShockspotSettings): Reach {
  const limit = s.strokeMm - HARD_STOP_MARGIN_MM;
  const want = s.originMm + s.depthMm;
  const farMm = Math.min(want, limit);
  return { farMm, depthMm: Math.max(0, farMm - s.originMm), short: want > limit + 1e-9 };
}

/** "Only 87 mm of the 120 mm depth fit beyond the entry point …", undefined when it fits */
export function reachWarning(s: ShockspotSettings): string | undefined {
  const r = reach(s);
  if (!r.short) return undefined;
  return (
    `Only ${round1(r.depthMm)} mm of the ${s.depthMm} mm depth fit beyond the entry point (${s.originMm} mm) on a ` +
    `${s.strokeMm} mm machine. Move the machine closer, then find the entry point again, or choose a smaller depth.`
  );
}

/** a script position 0..1 as mm from home */
export function targetMm(pos: number, s: ShockspotSettings): number {
  const r = reach(s);
  const p = clamp(Number.isFinite(pos) ? pos : 0, 0, 1);
  const deep = s.deepAt === "bottom" ? 1 - p : p;
  return clamp(s.originMm + deep * r.depthMm, 0, s.strokeMm - HARD_STOP_MARGIN_MM);
}

/** where mm from home sits as a script position 0..1 (for the output meter) */
export function positionOf(mm: number, s: ShockspotSettings): number {
  const r = reach(s);
  if (r.depthMm <= 0) return 0;
  const deep = clamp((mm - s.originMm) / r.depthMm, 0, 1);
  return s.deepAt === "bottom" ? 1 - deep : deep;
}

/** softness 0..100 as acceleration in G: 0.5 G at 0, 0.05 G at 100, log-scaled */
export function accelForSoftness(softness: number): number {
  const s = clamp(Number.isFinite(softness) ? softness : 50, 0, 100) / 100;
  return ACCEL_HARD_G * Math.pow(ACCEL_SOFT_G / ACCEL_HARD_G, s);
}

export interface PlannedMove {
  /** where to go, mm from home */
  targetMm: number;
  /** speed, mm/s */
  speed: number;
  /** acceleration, G */
  accelG: number;
  /** the move was cut short because it couldn't arrive in time */
  shortened: boolean;
}

/**
 * The move from `fromMm` to `toMm` within `ms`, at acceleration `accelG` and
 * at most `maxSpeed` mm/s: the cruise speed of a trapezoid that takes
 * exactly `ms`, or the farthest it can get in `ms` when the distance doesn't
 * fit.
 */
export function planMove(fromMm: number, toMm: number, ms: number, accelG: number, maxSpeed: number): PlannedMove {
  const a = Math.max(1e-6, accelG) * G_MM_S2;
  const T = Math.max(1, ms) / 1000;
  const vmax = Math.max(0.01, maxSpeed);
  const d = Math.abs(toMm - fromMm);
  const dir = toMm >= fromMm ? 1 : -1;
  if (d < 1e-6) return { targetMm: toMm, speed: 0.01, accelG, shortened: false };
  // the most distance T allows: triangular (peak a·T/2) or capped at vmax
  const vPeak = Math.min(vmax, (a * T) / 2);
  const reachable = vPeak >= vmax ? vmax * (T - vmax / a) : (a * T * T) / 4;
  if (d >= reachable) {
    const dd = Math.max(0, Math.min(d, reachable));
    return { targetMm: fromMm + dir * dd, speed: Math.max(0.01, vPeak), accelG, shortened: d > reachable + 1e-6 };
  }
  // v² − a·T·v + a·d = 0, the smaller root: accelerate to v, cruise, brake, all in T
  const disc = a * a * T * T - 4 * a * d;
  const v = (a * T - Math.sqrt(Math.max(0, disc))) / 2;
  return { targetMm: toMm, speed: Math.max(0.01, Math.min(vmax, v)), accelG, shortened: false };
}

/** how far easing in has come, 0..1, `sinceMs` after it started; 1 when easing is off */
export function easeFactor(sinceMs: number, easeInS: number): number {
  if (!(easeInS > 0)) return 1;
  if (!Number.isFinite(sinceMs)) return 1;
  return clamp(sinceMs / (easeInS * 1000), 0, 1);
}

/** the acceleration (G) and top speed (mm/s) while easing in, at factor f (1 = the settings') */
export function easedLimits(softness: number, maxSpeed: number, f: number): { accelG: number; maxSpeed: number } {
  const k = clamp(Number.isFinite(f) ? f : 1, 0, 1);
  const soft = EASE_START_SOFTNESS + (softness - EASE_START_SOFTNESS) * k;
  const start = Math.min(EASE_START_SPEED, maxSpeed);
  return { accelG: accelForSoftness(soft), maxSpeed: start + (maxSpeed - start) * k };
}

/**
 * Where a trapezoid move from `fromMm` to `toMm` at `speed` mm/s and
 * `accelG` is `elapsedMs` after it started: the controller's own profile,
 * used to follow the machine between status reads and to simulate it.
 */
export function trapezoidAt(fromMm: number, toMm: number, speed: number, accelG: number, elapsedMs: number): number {
  const d = Math.abs(toMm - fromMm);
  if (d < 1e-9 || !(elapsedMs > 0)) return fromMm;
  const dir = toMm >= fromMm ? 1 : -1;
  const a = Math.max(1e-6, accelG) * G_MM_S2;
  const t = elapsedMs / 1000;
  let v = Math.max(0.01, speed);
  // too short to reach the speed: a triangle
  if (d < (v * v) / a) v = Math.sqrt(a * d);
  const ta = v / a;
  const tc = (d - v * ta) / v;
  let s: number;
  if (t <= ta) s = 0.5 * a * t * t;
  else if (t <= ta + tc) s = 0.5 * v * ta + v * (t - ta);
  else if (t < 2 * ta + tc) {
    const r = 2 * ta + tc - t;
    s = d - 0.5 * a * r * r;
  } else s = d;
  return fromMm + dir * clamp(s, 0, d);
}

/** how long that move takes, ms */
export function trapezoidMs(fromMm: number, toMm: number, speed: number, accelG: number): number {
  const d = Math.abs(toMm - fromMm);
  if (d < 1e-9) return 0;
  const a = Math.max(1e-6, accelG) * G_MM_S2;
  let v = Math.max(0.01, speed);
  if (d < (v * v) / a) v = Math.sqrt(a * d);
  return ((2 * v) / a + (d - (v * v) / a) / v) * 1000;
}
