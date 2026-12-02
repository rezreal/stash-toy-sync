// Arousal from a pressure sensor, after the Edge-o-Matic's approach
// (MausTec/edge-o-matic-3000, src/orgasm_control.c; reimplemented, with time
// taken from the readings so it doesn't depend on the sample rate). Pure.
//
// A contraction shows as a pressure peak. Each peak adds its height above the
// trough before it to the arousal value, on the first reading past the peak;
// peaks lower than `minPeak` are noise and add nothing. The value decays all
// the time: `retainPerSecond` of it is left after one second. No baseline is
// involved, so slow drift (warming up, shifting position) adds nothing.

export interface ArousalOptions {
  /** the share of the arousal left after one second, 0..1 (Edge-o-Matic's default: 0.6) */
  retainPerSecond?: number;
}

export interface ArousalTracker {
  /** one reading: pressure in kPa at `at` ms; peaks below minPeak (kPa) are ignored */
  sample(pressure: number, at: number, minPeak: number): void;
  /** the arousal at `at` ms (decayed since the last reading): a score without a unit, not a pressure. Its scale follows the readings' (kPa here), so a threshold only means something for one sensor and fit */
  value(at: number): number;
  reset(): void;
}

export const DEFAULT_RETAIN_PER_SECOND = 0.6;

export function createArousalTracker(opts: ArousalOptions = {}): ArousalTracker {
  const retain = Math.min(0.99, Math.max(0.01, opts.retainPerSecond ?? DEFAULT_RETAIN_PER_SECOND));
  let arousal = 0;
  /** when `arousal` was last brought up to date */
  let asOf: number | undefined;
  let last: number | undefined;
  /** the lowest pressure since the last counted peak */
  let trough = Infinity;

  function decayTo(at: number): void {
    if (asOf !== undefined && at > asOf) arousal *= Math.pow(retain, (at - asOf) / 1000);
    if (asOf === undefined || at > asOf) asOf = at;
  }

  return {
    sample(pressure, at, minPeak) {
      if (!Number.isFinite(pressure)) return;
      decayTo(at);
      if (last === undefined) {
        last = pressure;
        trough = pressure;
        return;
      }
      if (pressure < last) {
        // falling: `last` was a peak if it stood high enough above the trough
        const height = last - trough;
        if (height > 0 && height >= minPeak) {
          arousal += height;
          trough = pressure;
        }
        if (pressure < trough) trough = pressure;
      }
      last = pressure;
    },
    value(at) {
      if (asOf === undefined || at <= asOf) return arousal;
      return arousal * Math.pow(retain, (at - asOf) / 1000);
    },
    reset() {
      arousal = 0;
      asOf = undefined;
      last = undefined;
      trough = Infinity;
    },
  };
}
