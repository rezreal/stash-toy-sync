// Contractions from a pressure sensor: each one counted, and how densely they
// come, in contractions per minute. Time is taken from the readings, so it
// doesn't depend on the sample rate. Pure.
//
// - A contraction is a rise of at least the minimum height above the lowest
//   reading of the last TROUGH_WINDOW_MS, followed by a fall back by at least
//   FALL_SHARE of that rise. The rise has to be quick: breathing and slow
//   drift move the pressure as far, but over seconds. It counts once, on the fall: a squeeze held for a
//   while is one contraction, however long it is held. A rise that hasn't
//   fallen after MAX_RISE_MS isn't one (slow drift, a held clench) and is
//   dropped.
// - The minimum height follows the contractions themselves: ADAPT_SHARE of the
//   median height of the last HEIGHTS_KEPT, never below the noise floor. How
//   high a contraction rises only decides whether it counts; past that, a hard
//   squeeze counts as much as a light one. So the density hardly depends on how
//   far the plug is inflated.
// - Two contractions less than MIN_GAP_MS apart are one.
// - Density: each contraction weighs exp(−age / window), summed and divided
//   by the window: a steady rate r per minute reads r, and a change shows
//   within about one window.

export interface Contraction {
  /** ms of the reading that completed it (the fall) */
  at: number;
  /** how far it rose, kPa */
  height: number;
}

export interface ContractionOptions {
  /** kPa: no rise below this is a contraction */
  noiseFloor?: number;
}

export interface ContractionTracker {
  /** one reading: pressure in kPa at `at` ms; returns the contraction it completed, if any */
  sample(pressure: number, at: number): Contraction | undefined;
  /** contractions per minute at `at` ms, weighted over `windowMs` */
  density(at: number, windowMs: number): number;
  /** the rise a contraction needs now, kPa */
  minHeight(): number;
  /** the median height of the recent contractions, kPa; undefined before the first */
  typicalHeight(): number | undefined;
  /** contractions counted since the last reset */
  count(): number;
  reset(): void;
}

export const NOISE_FLOOR_KPA = 0.5;
export const ADAPT_SHARE = 0.25;
export const HEIGHTS_KEPT = 10;
export const FALL_SHARE = 0.5;
export const TROUGH_WINDOW_MS = 800;
export const MAX_RISE_MS = 15_000;
export const MIN_GAP_MS = 300;
/** contractions older than this weigh nothing any more (5 of the longest window) */
const KEEP_MS = 5 * 60_000;
/** the density window is kept in this range (ms) */
export const MIN_WINDOW_MS = 1000;

export function createContractionTracker(opts: ContractionOptions = {}): ContractionTracker {
  const floor = Math.max(0.01, opts.noiseFloor ?? NOISE_FLOOR_KPA);
  /** readings since the last contraction (or drop), for the trough */
  let recent: { at: number; p: number }[] = [];
  let rising = false;
  let base = 0;
  let top = 0;
  let riseAt = 0;
  let lastCountAt = -Infinity;
  let heights: number[] = [];
  let times: number[] = [];
  let counted = 0;

  function typical(): number | undefined {
    if (heights.length === 0) return undefined;
    const sorted = [...heights].sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  }

  function minHeight(): number {
    return Math.max(floor, ADAPT_SHARE * (typical() ?? 0));
  }

  function restart(pressure: number, at: number): void {
    rising = false;
    recent = [{ at, p: pressure }];
  }

  return {
    sample(pressure, at) {
      if (!Number.isFinite(pressure) || !Number.isFinite(at)) return undefined;
      if (!rising) {
        recent.push({ at, p: pressure });
        while (recent.length > 1 && at - recent[0]!.at > TROUGH_WINDOW_MS) recent.shift();
        let trough = Infinity;
        for (const r of recent) if (r.p < trough) trough = r.p;
        if (pressure - trough >= minHeight()) {
          rising = true;
          base = trough;
          top = pressure;
          riseAt = at;
        }
        return undefined;
      }
      if (pressure > top) top = pressure;
      const height = top - base;
      if (pressure <= top - height * FALL_SHARE) {
        restart(pressure, at);
        if (at - lastCountAt < MIN_GAP_MS) return undefined;
        lastCountAt = at;
        counted++;
        heights.push(height);
        if (heights.length > HEIGHTS_KEPT) heights.shift();
        times.push(at);
        while (times.length > 0 && at - times[0]! > KEEP_MS) times.shift();
        return { at, height: Math.round(height * 100) / 100 };
      }
      if (at - riseAt > MAX_RISE_MS) restart(pressure, at);
      return undefined;
    },
    density(at, windowMs) {
      const w = Math.max(MIN_WINDOW_MS, Number.isFinite(windowMs) ? windowMs : MIN_WINDOW_MS);
      let sum = 0;
      for (const t of times) {
        const age = at - t;
        sum += age <= 0 ? 1 : Math.exp(-age / w);
      }
      return (sum / w) * 60_000;
    },
    minHeight,
    typicalHeight: typical,
    count: () => counted,
    reset() {
      recent = [];
      rising = false;
      lastCountAt = -Infinity;
      heights = [];
      times = [];
      counted = 0;
    },
  };
}
