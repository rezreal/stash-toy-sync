// What the Civet panel's pressure line needs to know about the readings. Pure, tested.
import type { SensorReading } from "../devices/types.ts";

/** the y range never gets narrower than this (kPa), so noise doesn't fill the height */
export const MIN_SPAN_KPA = 2;

/** the lowest and highest pressure of the readings; undefined without any */
export function pressureRange(readings: readonly SensorReading[]): { min: number; max: number } | undefined {
  if (readings.length === 0) return undefined;
  let min = Infinity;
  let max = -Infinity;
  for (const r of readings) {
    if (r.pressure < min) min = r.pressure;
    if (r.pressure > max) max = r.pressure;
  }
  return { min, max };
}

/** the pressure at the bottom of the line and the height in kPa: the readings' range, centred, at least MIN_SPAN_KPA */
export function traceScale(range: { min: number; max: number }): { lo: number; span: number } {
  const span = Math.max(MIN_SPAN_KPA, range.max - range.min);
  return { lo: (range.min + range.max) / 2 - span / 2, span };
}
