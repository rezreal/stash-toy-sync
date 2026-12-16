// The Coyote's fixed pulse feel: per channel a pulse frequency (Hz) and a
// pulse shape (0..100 %), used whenever no script channel drives them.
// Pure apart from the injectable storage.
//
// Two layers, per channel and field, the first set one wins:
// 1. the scene's options for the device instance (scene map `options`):
//      { "freqA": 30, "shapeB": 60 }
// 2. the device's own feel, stored per physical device in localStorage
//    ("toysync.feel.<kind>.<id>"), set on the devices page
// then the built-in default (50 Hz, 100 %: what the Coyote output before).
//
// Shape: Coyote 3.0 waveform intensity (100 = a flat, full wave), Coyote 2.0
// pulse width (100 % = 60 µs, the width it always used). Lower = softer.
import type { StorageLike } from "../devices/calibration.ts";
import type { DeviceKind } from "../devices/types.ts";

export type FeelChannel = "a" | "b";

export interface ChannelFeel {
  /** pulse frequency in Hz, FEEL_HZ.min..FEEL_HZ.max */
  hz: number;
  /** pulse shape in %, 0..100 */
  shape: number;
}

export type Feel = Record<FeelChannel, ChannelFeel>;

/** a partial feel: what one layer sets */
export type FeelPatch = Partial<Record<FeelChannel, Partial<ChannelFeel>>>;

export const FEEL_HZ = { min: 1, max: 200 } as const;
export const DEFAULT_FEEL_HZ = 50;
export const DEFAULT_FEEL_SHAPE = 100;
export const DEFAULT_FEEL: Readonly<Feel> = Object.freeze({
  a: Object.freeze({ hz: DEFAULT_FEEL_HZ, shape: DEFAULT_FEEL_SHAPE }),
  b: Object.freeze({ hz: DEFAULT_FEEL_HZ, shape: DEFAULT_FEEL_SHAPE }),
}) as Feel;

/** the scene option keys, per channel and field */
export const FEEL_OPTION_KEYS = {
  a: { hz: "freqA", shape: "shapeA" },
  b: { hz: "freqB", shape: "shapeB" },
} as const;

function num(v: unknown): number | undefined {
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** a frequency in Hz, rounded and clamped; undefined when not a number */
export function readHz(v: unknown): number | undefined {
  const n = num(v);
  return n === undefined ? undefined : clamp(Math.round(n), FEEL_HZ.min, FEEL_HZ.max);
}

/** a shape in %, rounded and clamped; undefined when not a number */
export function readShape(v: unknown): number | undefined {
  const n = num(v);
  return n === undefined ? undefined : clamp(Math.round(n), 0, 100);
}

function readChannel(v: unknown): Partial<ChannelFeel> {
  if (!v || typeof v !== "object") return {};
  const o = v as Record<string, unknown>;
  const out: Partial<ChannelFeel> = {};
  const hz = readHz(o.hz);
  const shape = readShape(o.shape);
  if (hz !== undefined) out.hz = hz;
  if (shape !== undefined) out.shape = shape;
  return out;
}

/** a stored or edited feel, every unreadable field dropped */
export function readFeelPatch(v: unknown): FeelPatch {
  if (!v || typeof v !== "object") return {};
  const o = v as Record<string, unknown>;
  const out: FeelPatch = {};
  for (const c of ["a", "b"] as const) {
    const ch = readChannel(o[c]);
    if (Object.keys(ch).length > 0) out[c] = ch;
  }
  return out;
}

/** what a scene's options set (freqA, shapeA, freqB, shapeB) */
export function sceneFeel(options: Readonly<Record<string, unknown>> | undefined): FeelPatch {
  const out: FeelPatch = {};
  if (!options) return out;
  for (const c of ["a", "b"] as const) {
    const hz = readHz(options[FEEL_OPTION_KEYS[c].hz]);
    const shape = readShape(options[FEEL_OPTION_KEYS[c].shape]);
    const ch: Partial<ChannelFeel> = {};
    if (hz !== undefined) ch.hz = hz;
    if (shape !== undefined) ch.shape = shape;
    if (Object.keys(ch).length > 0) out[c] = ch;
  }
  return out;
}

/**
 * The scene options with one feel field set (a number) or removed
 * (undefined); other options are kept. undefined when nothing is left.
 */
export function withSceneFeel(
  options: Readonly<Record<string, unknown>> | undefined,
  channel: FeelChannel,
  field: keyof ChannelFeel,
  value: number | undefined,
): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = { ...(options ?? {}) };
  const key = FEEL_OPTION_KEYS[channel][field];
  const v = value === undefined ? undefined : field === "hz" ? readHz(value) : readShape(value);
  if (v === undefined) delete out[key];
  else out[key] = v;
  return Object.keys(out).length > 0 ? out : undefined;
}

/** layers merged per field, first set one wins, then the default */
export function resolveFeel(...layers: (FeelPatch | undefined)[]): Feel {
  const pick = (c: FeelChannel, f: keyof ChannelFeel): number => {
    for (const l of layers) {
      const v = l?.[c]?.[f];
      if (v !== undefined) return v;
    }
    return DEFAULT_FEEL[c][f];
  };
  return { a: { hz: pick("a", "hz"), shape: pick("a", "shape") }, b: { hz: pick("b", "hz"), shape: pick("b", "shape") } };
}

// --- storage ---------------------------------------------------------------------------

function defaultStorage(): StorageLike | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

export function feelKey(kind: DeviceKind, id: string): string {
  return `toysync.feel.${kind}.${id}`;
}

/** the device's stored feel ({} when none or unreadable) */
export function loadFeel(kind: DeviceKind, id: string, storage: StorageLike | undefined = defaultStorage()): FeelPatch {
  try {
    const raw = storage?.getItem(feelKey(kind, id));
    return raw ? readFeelPatch(JSON.parse(raw)) : {};
  } catch {
    return {};
  }
}

/** stores the device's feel (an empty one is removed); false when storage failed */
export function saveFeel(kind: DeviceKind, id: string, feel: FeelPatch, storage: StorageLike | undefined = defaultStorage()): boolean {
  try {
    if (!storage) return false;
    const clean = readFeelPatch(feel);
    if (Object.keys(clean).length === 0) storage.removeItem(feelKey(kind, id));
    else storage.setItem(feelKey(kind, id), JSON.stringify(clean));
    return true;
  } catch {
    return false;
  }
}
