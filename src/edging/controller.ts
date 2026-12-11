// Edging: holds the output back when a pressure sensor says the wearer is
// close. How close is the density of contractions (contractions.ts), in
// contractions per minute: how often they come, not how hard. The control
// loop follows the Edge-o-Matic's (MausTec/edge-o-matic-3000,
// src/orgasm_control.c; reimplemented). Time, timers and randomness are
// injected; no DOM.
//
// - Edging works only in an edging scene (`active`: the scene carries the
//   edging tag, or its mapping switches edging on; src/edging/scene.ts).
//   There, armed means release is denied: always, unless a plugin speaks
//   ("toysync:edging" { source, allow }); then it is denied while any plugin
//   says allow: false. Outside an edging scene nothing is armed, whatever
//   plugins say (what they said is kept for the next edging scene).
// - While armed, the output is scaled by the ramp and by how close the
//   density is: full up to FADE_FROM_SHARE of the threshold (contractions
//   come all the time while aroused at all), then fading to 0 at it. When the
//   density passes the threshold while the video plays, that is an edge: the
//   output goes to 0 and self-timed devices are held (the gain doesn't reach
//   them) for the cooldown plus a random extra, starting over for as long as
//   the density stays above the threshold. Then the output ramps from 0 back up; for the first
//   moment after resuming no edge is taken (the restart itself moves the
//   sensor).
// - Without a fresh sensor reading while armed, everything is held: no
//   sensor, no output. A dead sensor battery ends the session.
// - Edging only ever lowers the output. Not armed, it removes its gain.
//   Nudges aren't output in that sense: they stay possible during a hold,
//   and the approach to an edge asks for one (knock.ts): `nudgeShare` of the
//   threshold is the density it comes at (1 = at the edge itself, 0 = never).
//   Below 1 the controller reports the approach once per climb: again only
//   after the density fell back under REARM_SHARE of that level.
// - The highest density since the last reset is kept as `peak`, with the
//   contractions counted since, for finding one's threshold.
// - Slowdown (`slowest` < 1): the video slows down as the density approaches the
//   edge, and the output with it (it follows the video's time). From the
//   approach level (the nudge level, else APPROACH_DEFAULT_SHARE of the
//   threshold) the rate eases from 1 down to `slowest` at the threshold;
//   during the cooldown it stays there, and the ramp brings it back to 1 with
//   the output. `slowest` 0 = pause at the edge: the approach slows to
//   PAUSE_APPROACH_RATE and the video pauses during the cooldown. The rate
//   is a factor on the speed the user chose (src/player/rate.ts applies it).
// - An orgasm (orgasm.ts) is reported, with whether it was allowed.
// - Every contraction is reported too (for recording a session).
import { createListeners, type Timers } from "../util/timers.ts";
import { createContractionTracker, type Contraction } from "./contractions.ts";
import { createOrgasmDetector } from "./orgasm.ts";

export interface EdgingSettings {
  /** the open scene is an edging scene (its tag, or its own mapping) */
  active: boolean;
  /** the contraction density that counts as the edge, contractions per minute */
  threshold: number;
  /** how far back the density looks: a contraction weighs e⁻¹ after this long (ms) */
  windowMs: number;
  cooldownMs: number;
  /** how long the output takes back up from 0 after a hold */
  rampMs: number;
  /** the share of the threshold at which the approach asks for a nudge: 0 = never, 1 = at the edge itself */
  nudgeShare: number;
  /** the slowest playback rate at the edge, 0..1: 1 = no slowdown, 0 = pause at the edge */
  slowest: number;
}

export type EdgingPhase = "off" | "running" | "cooldown" | "resuming" | "no-sensor";

export interface EdgingStatus {
  /** release is denied: the output is held back at the edge */
  armed: boolean;
  phase: EdgingPhase;
  /** contractions per minute now, and the threshold they are held against */
  density: number;
  threshold: number;
  /** the factor edging puts on the output, 0..1 (1 while off) */
  gain: number;
  /** edges since edging was last armed */
  edges: number;
  /** the highest density since the last resetPeak() (or page load) */
  peak: number;
  /** contractions counted since the last resetPeak() (or page load) */
  contractions: number;
  /** the factor edging puts on the playback speed, 0..1 (0 = paused at the edge; 1 while off) */
  rate: number;
}

export interface ApproachEvent {
  /** ms on the page's clock */
  at: number;
  density: number;
  threshold: number;
  /** the share of the threshold that was reached (the nudgeShare setting) */
  share: number;
}

export interface EdgeEvent {
  /** ms on the page's clock */
  at: number;
  density: number;
  threshold: number;
  /** this edge's number since edging was armed (1 = the first) */
  edges: number;
}

export interface OrgasmEvent {
  at: number;
  /** release was allowed (edging wasn't armed) when it happened */
  allowed: boolean;
  /** true: a rhythm of contractions; false: a clench held for seconds */
  rhythmic: boolean;
}

export interface EdgingDeps {
  now: () => number;
  timers: Timers;
  /** 0..1, default Math.random */
  random?: () => number;
  settings(): EdgingSettings;
  /** the video is playing: only then can an edge happen */
  playing(): boolean;
  /** the factor for the output, null = none (edging is off) */
  setGain(gain: number | null): void;
  /** hold the devices the gain doesn't reach */
  setHeld(held: boolean): void;
  /** the factor for the playback speed, 0 = pause, null = none (edging is off); optional */
  setRate?(rate: number | null): void;
}

export interface EdgingController {
  /** one reading of the sensor (kPa, ms on the page's clock) */
  reading(pressure: number, at: number): void;
  /** a plugin allows or denies release; null withdraws what it said */
  setAllow(source: unknown, allow: unknown): boolean;
  /** recompute now (the settings changed) */
  refresh(): void;
  status(): EdgingStatus;
  onChange(cb: (s: EdgingStatus) => void): () => void;
  /** the density climbed to nudgeShare of the threshold while armed and playing (only for a share between 0 and 1) */
  onApproach(cb: (e: ApproachEvent) => void): () => void;
  onEdge(cb: (e: EdgeEvent) => void): () => void;
  onOrgasm(cb: (e: OrgasmEvent) => void): () => void;
  /** every contraction counted, armed or not */
  onContraction(cb: (e: Contraction) => void): () => void;
  /** forget the highest density seen and the contractions counted */
  resetPeak(): void;
  dispose(): void;
}

/** how often the output is recomputed while armed */
export const TICK_MS = 100;
/** no reading for this long: the sensor is gone */
export const SENSOR_STALE_MS = 2000;
/** after resuming, no edge is taken for this long */
export const HOLDOFF_MS = 1000;
/** the most the random extra adds to a cooldown */
export const COOLDOWN_JITTER_MS = 1000;
/** the gain moves in these steps, so a slow ramp isn't a flood of changes */
export const GAIN_STEP = 0.05;
/** an approach is reported again once the density fell under this share of the level it is reported at */
export const REARM_SHARE = 0.5;
/** where the slowdown starts when the nudge level doesn't say (no nudge, or a nudge at the edge itself) */
export const APPROACH_DEFAULT_SHARE = 0.8;
/** with pause at the edge, the approach slows down to this rate first */
export const PAUSE_APPROACH_RATE = 0.25;
/** the rate moves in these steps */
export const RATE_STEP = 0.05;
/** the most the rate changes in a second (a pause and the start after it are at once) */
export const RATE_SLEW_PER_SECOND = 1;
/** browsers play no slower than this */
export const MIN_PLAYBACK_RATE = 0.0625;
/** the output is full up to this share of the threshold, and fades from there to 0 at it */
export const FADE_FROM_SHARE = 0.5;
/** orgasm detection: a clench stands half a usual contraction above the baseline, and at least this many kPa */
export const CLENCH_TYPICAL_SHARE = 0.5;
export const CLENCH_MIN_KPA = 1;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** the output's factor for a density: 1 up to FADE_FROM_SHARE of the threshold, 0 at it */
export function closeness(density: number, threshold: number): number {
  if (!(threshold > 0)) return 0;
  return clamp01((1 - density / threshold) / (1 - FADE_FROM_SHARE));
}

/** a usable slowest rate: 0 (pause), MIN_PLAYBACK_RATE..1; anything unusable = no slowdown */
export function slowestOf(v: number): number {
  if (!Number.isFinite(v) || v >= 1) return 1;
  if (v <= 0) return 0;
  return Math.max(MIN_PLAYBACK_RATE, v);
}

export function createEdgingController(deps: EdgingDeps): EdgingController {
  const random = deps.random ?? Math.random;
  const contractions = createContractionTracker();
  const orgasm = createOrgasmDetector();
  const allows = new Map<string, boolean>();
  const changeListeners = createListeners<EdgingStatus>();
  const edgeListeners = createListeners<EdgeEvent>();
  const approachListeners = createListeners<ApproachEvent>();
  const orgasmListeners = createListeners<OrgasmEvent>();
  const contractionListeners = createListeners<Contraction>();

  let phase: EdgingPhase = "off";
  let lastReadingAt: number | undefined;
  /** when the output last started back up from 0; undefined: it never stopped */
  let resumedAt: number | undefined;
  let cooldownStart = 0;
  let cooldownMs = 0;
  let edges = 0;
  /** this climb's approach was reported */
  let approached = false;
  let peak = 0;
  /** contractions counted at the last resetPeak() */
  let countedAtReset = 0;
  let gain = 1;
  let rate = 1;
  let rateAt: number | undefined;
  let timer: unknown;
  let lastKey = "";
  let disposed = false;

  /** release is denied: in an edging scene, unless the plugins that spoke all allow it */
  function armed(): boolean {
    if (!deps.settings().active) return false;
    if (allows.size > 0) return [...allows.values()].some((a) => !a);
    return true;
  }

  function status(): EdgingStatus {
    const s = deps.settings();
    return {
      armed: phase !== "off",
      phase,
      density: Math.round(level(deps.now(), s) * 10) / 10,
      threshold: s.threshold,
      gain,
      edges,
      peak: Math.round(peak * 10) / 10,
      contractions: contractions.count() - countedAtReset,
      rate,
    };
  }

  function level(at: number, s: EdgingSettings): number {
    return contractions.density(at, s.windowMs);
  }

  function publish(): void {
    const s = status();
    // the density changes all the time: listeners hear it at most in 5 % steps of the threshold
    const key = JSON.stringify([s.phase, s.gain, s.rate, s.edges, s.threshold, Math.round((s.density / (s.threshold || 1)) * 20), s.peak, s.contractions]);
    if (key === lastKey) return;
    lastKey = key;
    changeListeners.emit(s);
  }

  function schedule(): void {
    if (timer !== undefined || disposed) return;
    timer = deps.timers.setTimeout(() => {
      timer = undefined;
      update();
    }, TICK_MS);
  }

  function update(): void {
    if (disposed) return;
    const now = deps.now();
    const s = deps.settings();
    if (!armed()) {
      if (phase !== "off") {
        phase = "off";
        resumedAt = undefined;
        edges = 0;
      }
      approached = false;
      if (timer !== undefined) deps.timers.clearTimeout(timer);
      timer = undefined;
      gain = 1;
      rate = 1;
      rateAt = undefined;
      deps.setHeld(false);
      deps.setGain(null);
      deps.setRate?.(null);
      publish();
      return;
    }
    const density = level(now, s);
    const live = lastReadingAt !== undefined && now - lastReadingAt <= SENSOR_STALE_MS;
    if (!live) {
      phase = "no-sensor";
    } else if (phase === "no-sensor") {
      // the sensor is back: up from 0 again
      phase = "resuming";
      resumedAt = now;
    } else if (phase === "off") {
      phase = "running";
    }

    if (phase === "cooldown") {
      if (density > s.threshold) cooldownStart = now; // still there: the cooldown starts over
      if (now - cooldownStart >= cooldownMs) {
        phase = "resuming";
        resumedAt = now;
      }
    }

    const approachAt = s.nudgeShare * s.threshold;
    if (!(s.nudgeShare > 0 && s.nudgeShare < 1) || density < approachAt * REARM_SHARE) {
      approached = false;
    } else if (!approached && density >= approachAt && (phase === "running" || phase === "resuming") && deps.playing()) {
      approached = true;
      approachListeners.emit({ at: now, density, threshold: s.threshold, share: s.nudgeShare });
    }

    let ramp = 1;
    if (phase === "running" || phase === "resuming") {
      const since = resumedAt === undefined ? Infinity : now - resumedAt;
      ramp = s.rampMs > 0 ? clamp01(since / s.rampMs) : 1;
      if (density > s.threshold && since >= HOLDOFF_MS && deps.playing()) {
        phase = "cooldown";
        cooldownStart = now;
        cooldownMs = s.cooldownMs + Math.floor(clamp01(random()) * COOLDOWN_JITTER_MS);
        edges++;
        edgeListeners.emit({ at: now, density, threshold: s.threshold, edges });
      } else {
        phase = ramp < 1 ? "resuming" : "running";
      }
    }

    const holding = phase === "cooldown" || phase === "no-sensor";
    const raw = holding ? 0 : ramp * closeness(density, s.threshold);
    gain = Math.round(raw / GAIN_STEP) * GAIN_STEP;
    gain = Math.round(gain * 100) / 100;
    rate = nextRate(targetRate(phase, density, ramp, s), now);
    deps.setHeld(holding);
    deps.setGain(gain);
    deps.setRate?.(rate);
    publish();
    schedule();
  }

  /** the rate edging aims for now (before the slew limit) */
  function targetRate(ph: EdgingPhase, density: number, ramp: number, s: EdgingSettings): number {
    const slowest = slowestOf(s.slowest);
    if (slowest >= 1 || ph === "no-sensor" || ph === "off") return 1;
    if (ph === "cooldown") return slowest;
    const floor = slowest > 0 ? slowest : PAUSE_APPROACH_RATE;
    const from = s.nudgeShare > 0 && s.nudgeShare < 1 ? s.nudgeShare : APPROACH_DEFAULT_SHARE;
    const share = s.threshold > 0 ? density / s.threshold : 0;
    const near = clamp01((share - from) / (1 - from));
    const approach = 1 - (1 - floor) * near;
    const back = floor + (1 - floor) * ramp;
    return Math.min(approach, back);
  }

  /** steps of RATE_STEP, at most RATE_SLEW_PER_SECOND a second; into and out of a pause at once */
  function nextRate(target: number, now: number): number {
    const stepped = target <= 0 ? 0 : Math.max(MIN_PLAYBACK_RATE, Math.round(target / RATE_STEP) * RATE_STEP);
    const since = rateAt === undefined ? 0 : now - rateAt;
    rateAt = now;
    if (stepped === 0 || rate === 0 || stepped === rate) return Math.round(stepped * 1000) / 1000;
    const most = (RATE_SLEW_PER_SECOND * Math.max(since, TICK_MS)) / 1000;
    const next = stepped > rate ? Math.min(stepped, rate + most) : Math.max(stepped, rate - most);
    return Math.round(next * 1000) / 1000;
  }

  return {
    reading(pressure, at) {
      if (disposed || !Number.isFinite(pressure)) return;
      const s = deps.settings();
      lastReadingAt = at;
      const contraction = contractions.sample(pressure, at);
      const density = level(at, s);
      peak = Math.max(peak, density);
      const found = orgasm.sample(pressure, at, {
        density,
        threshold: s.threshold,
        sustained: Math.max(CLENCH_MIN_KPA, CLENCH_TYPICAL_SHARE * (contractions.typicalHeight() ?? 0)),
        minPeak: contractions.minHeight() / 2,
      });
      if (contraction) contractionListeners.emit(contraction);
      if (found) orgasmListeners.emit({ at, allowed: phase === "off", rhythmic: found.rhythmic });
      if (phase === "off" && !armed()) publish(); // the density is shown also while edging is off
      else update();
    },
    setAllow(source, allow) {
      if (typeof source !== "string" || source.trim() === "") return false;
      const key = source.trim();
      if (allow === null) allows.delete(key);
      else if (allow === true || allow === false) allows.set(key, allow);
      else return false;
      update();
      return true;
    },
    refresh: update,
    status,
    onChange: (cb) => changeListeners.add(cb),
    onApproach: (cb) => approachListeners.add(cb),
    onEdge: (cb) => edgeListeners.add(cb),
    onOrgasm: (cb) => orgasmListeners.add(cb),
    onContraction: (cb) => contractionListeners.add(cb),
    resetPeak() {
      peak = 0;
      countedAtReset = contractions.count();
      publish();
    },
    dispose() {
      disposed = true;
      if (timer !== undefined) deps.timers.clearTimeout(timer);
      timer = undefined;
      changeListeners.clear();
      edgeListeners.clear();
      approachListeners.clear();
      orgasmListeners.clear();
      contractionListeners.clear();
    },
  };
}
