// Orgasm detection from a pressure sensor, after the Edge-o-Matic's detector
// (MausTec/edge-o-matic-3000, src/orgasm_detection.c; reimplemented). Pure.
//
// - A slow baseline follows the pressure (about 5 s); while something is
//   going on it only follows downward, so a held clench doesn't become the
//   new normal.
// - idle -> sustained: the pressure stands `sustained` kPa above the baseline
//   while the contraction density is at least `gate` of its threshold.
// - sustained -> detected: either the clench holds for `fallbackMs`, or at
//   least `minPeaks` peaks follow each other `intervalMinMs`..`intervalMaxMs`
//   apart with a steady rhythm (the contractions of an orgasm come about
//   0.8 s apart). A rhythm needs only half the density gate.
// - detected -> idle once the pressure has been back near the baseline for
//   `recoveryMs`.
// At the Civet's 10 readings per second a contraction is 5 to 12 readings:
// enough for the three-reading peak test, with little to spare.

export interface OrgasmOptions {
  baselineTauMs?: number;
  fallbackMs?: number;
  dropoutMs?: number;
  minPeaks?: number;
  intervalMinMs?: number;
  intervalMaxMs?: number;
  /** the most the intervals may scatter (standard deviation, ms) */
  intervalSpreadMs?: number;
  /** no peak for this long: the rhythm is lost */
  rhythmTimeoutMs?: number;
  /** the share of the density threshold needed to arm, 0..1 */
  gate?: number;
  recoveryMs?: number;
}

export const DEFAULT_ORGASM_OPTIONS: Required<OrgasmOptions> = {
  baselineTauMs: 5000,
  fallbackMs: 5000,
  dropoutMs: 500,
  minPeaks: 4,
  intervalMinMs: 500,
  intervalMaxMs: 1200,
  intervalSpreadMs: 200,
  rhythmTimeoutMs: 1500,
  gate: 0.7,
  recoveryMs: 3000,
};

export type OrgasmPhase = "idle" | "sustained" | "rhythmic" | "detected";

/** what one reading is judged against (from the edging threshold and the contractions seen) */
export interface OrgasmLevels {
  /** the contraction density now and its threshold (per minute) */
  density: number;
  threshold: number;
  /** kPa above the baseline that count as a clench */
  sustained: number;
  /** the least height of a peak, kPa */
  minPeak: number;
}

export interface OrgasmDetection {
  /** true: a steady rhythm of contractions; false: a clench held long enough */
  rhythmic: boolean;
}

export interface OrgasmDetector {
  /** one reading; returns the detection when this reading completed one */
  sample(pressure: number, at: number, levels: OrgasmLevels): OrgasmDetection | undefined;
  phase(): OrgasmPhase;
  baseline(): number | undefined;
  reset(): void;
}

const RING = 8;

export function createOrgasmDetector(options: OrgasmOptions = {}): OrgasmDetector {
  const o = { ...DEFAULT_ORGASM_OPTIONS, ...options };
  let phase: OrgasmPhase = "idle";
  let baseline: number | undefined;
  let lastAt: number | undefined;
  let recent: number[] = [];
  let trough = Infinity;
  let peaks: number[] = [];
  let peakCount = 0;
  let sustainedSince = 0;
  let lastAbove = 0;
  let detectedAt = 0;

  function toIdle(): void {
    phase = "idle";
    peaks = [];
    peakCount = 0;
    trough = Infinity;
  }

  function follow(pressure: number, at: number): void {
    if (baseline === undefined || lastAt === undefined) {
      baseline = pressure;
      return;
    }
    const alpha = 1 - Math.exp(-(at - lastAt) / o.baselineTauMs);
    if (phase === "idle" || pressure < baseline) baseline += alpha * (pressure - baseline);
  }

  /** the middle one of the last three readings is a peak high enough above the trough */
  function peak(minPeak: number): boolean {
    if (recent.length < 3) return false;
    const [a, b, c] = recent as [number, number, number];
    if (b > a && b >= c && b - trough >= minPeak) {
      trough = c;
      return true;
    }
    if (c < trough) trough = c;
    return false;
  }

  /** the last `n` peaks came in the expected cadence, steadily */
  function rhythm(n: number): boolean {
    if (peaks.length < n) return false;
    const intervals: number[] = [];
    for (let i = peaks.length - 1; i > 0 && intervals.length < n - 1; i--) {
      const d = peaks[i]! - peaks[i - 1]!;
      if (d < o.intervalMinMs || d > o.intervalMaxMs) break;
      intervals.push(d);
    }
    if (intervals.length < n - 1) return false;
    const mean = intervals.reduce((s, d) => s + d, 0) / intervals.length;
    const variance = intervals.reduce((s, d) => s + (d - mean) * (d - mean), 0) / intervals.length;
    return Math.sqrt(variance) <= o.intervalSpreadMs;
  }

  function note(at: number): void {
    peaks.push(at);
    if (peaks.length > RING) peaks.shift();
    peakCount++;
  }

  return {
    sample(pressure, at, levels) {
      if (!Number.isFinite(pressure)) return undefined;
      follow(pressure, at);
      lastAt = at;
      recent.push(pressure);
      if (recent.length > 3) recent.shift();
      const above = pressure - (baseline ?? pressure);
      const share = levels.threshold > 0 ? levels.density / levels.threshold : 1;
      let found: OrgasmDetection | undefined;

      switch (phase) {
        case "idle":
          if (above >= levels.sustained && share >= o.gate) {
            phase = "sustained";
            sustainedSince = at;
            lastAbove = at;
            peaks = [];
            peakCount = 0;
            trough = pressure;
          }
          break;
        case "sustained":
          if (above >= levels.sustained) lastAbove = at;
          else if (at - lastAbove > o.dropoutMs) {
            toIdle();
            break;
          }
          if (peak(levels.minPeak)) {
            note(at);
            if (rhythm(3)) {
              phase = "rhythmic";
              break;
            }
          }
          if (at - sustainedSince >= o.fallbackMs && share >= o.gate) {
            phase = "detected";
            detectedAt = at;
            found = { rhythmic: false };
          }
          break;
        case "rhythmic":
          if (peak(levels.minPeak)) note(at);
          if (peaks.length > 0 && at - peaks[peaks.length - 1]! > o.rhythmTimeoutMs) {
            phase = "sustained";
            break;
          }
          if (peakCount >= o.minPeaks && rhythm(o.minPeaks) && share >= o.gate / 2) {
            phase = "detected";
            detectedAt = at;
            found = { rhythmic: true };
          }
          break;
        case "detected":
          if (above < levels.sustained / 2) {
            if (at - detectedAt >= o.recoveryMs) toIdle();
          } else detectedAt = at;
          break;
      }
      return found;
    },
    phase: () => phase,
    baseline: () => baseline,
    reset() {
      toIdle();
      baseline = undefined;
      lastAt = undefined;
      recent = [];
    },
  };
}
