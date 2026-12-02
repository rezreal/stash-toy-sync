// Edging: holds the output back when a pressure sensor says the wearer is
// close, after the Edge-o-Matic's control loop (MausTec/edge-o-matic-3000,
// src/orgasm_control.c and its "depletion" mode; reimplemented). Time, timers
// and randomness are injected; no DOM.
//
// - Armed means release is denied: a plugin said so ("toysync:edging"
//   { source, allow: false }), or no plugin said anything and the `edging`
//   setting is on. While every plugin that spoke allows release, edging is
//   off, whatever the setting.
// - While armed, the output is scaled by ramp × (1 − arousal / threshold):
//   it fades as arousal (arousal.ts) climbs. When arousal passes the
//   threshold while the video plays, that is an edge: the output goes to 0
//   and self-timed devices are held (the gain doesn't reach them) for the
//   cooldown plus a random extra, starting over for as long as arousal stays
//   above the threshold. Then the output ramps from 0 back up; for the first
//   moment after resuming no edge is taken (the restart itself moves the
//   sensor).
// - Without a fresh sensor reading while armed, everything is held: no
//   sensor, no output. A dead sensor battery ends the session.
// - Edging only ever lowers the output. Not armed, it removes its gain.
//   Nudges aren't output in that sense: they stay possible during a hold,
//   and the approach to an edge asks for one (knock.ts): `nudgeShare` of the
//   threshold is the arousal it comes at (1 = at the edge itself, 0 = never).
//   Below 1 the controller reports the approach once per climb: again only
//   after arousal fell back under REARM_SHARE of that level.
// - The highest arousal since the last reset is kept as `peak`, for finding
//   one's threshold.
// - An orgasm (orgasm.ts) is reported, with whether it was allowed.
import { createListeners, type Timers } from "../util/timers.ts";
import { createArousalTracker } from "./arousal.ts";
import { createOrgasmDetector } from "./orgasm.ts";

export interface EdgingSettings {
  /** hold at the edge when no plugin says whether release is allowed */
  enabled: boolean;
  /** the arousal score (arousal.ts; no unit) that counts as the edge */
  threshold: number;
  cooldownMs: number;
  /** how long the output takes back up from 0 after a hold */
  rampMs: number;
  /** the share of the threshold at which the approach asks for a nudge: 0 = never, 1 = at the edge itself */
  nudgeShare: number;
}

export type EdgingPhase = "off" | "running" | "cooldown" | "resuming" | "no-sensor";

export interface EdgingStatus {
  /** release is denied: the output is held back at the edge */
  armed: boolean;
  phase: EdgingPhase;
  /** arousal now and the threshold it is held against */
  arousal: number;
  threshold: number;
  /** the factor edging puts on the output, 0..1 (1 while off) */
  gain: number;
  /** edges since edging was last armed */
  edges: number;
  /** the highest arousal since the last resetPeak() (or page load) */
  peak: number;
}

export interface ApproachEvent {
  /** ms on the page's clock */
  at: number;
  arousal: number;
  threshold: number;
  /** the share of the threshold that was reached (the nudgeShare setting) */
  share: number;
}

export interface EdgeEvent {
  /** ms on the page's clock */
  at: number;
  arousal: number;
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
  /** arousal climbed to nudgeShare of the threshold while armed and playing (only for a share between 0 and 1) */
  onApproach(cb: (e: ApproachEvent) => void): () => void;
  onEdge(cb: (e: EdgeEvent) => void): () => void;
  onOrgasm(cb: (e: OrgasmEvent) => void): () => void;
  /** forget the highest arousal seen */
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
/** an approach is reported again once arousal fell under this share of the level it is reported at */
export const REARM_SHARE = 0.5;
/** peaks below this share of the threshold add no arousal */
export const MIN_PEAK_SHARE = 0.1;
/** orgasm detection: a clench is this share of the threshold above the baseline, its peaks at least that share high */
export const CLENCH_SHARE = 1 / 3;
export const CLENCH_PEAK_SHARE = 1 / 15;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

export function createEdgingController(deps: EdgingDeps): EdgingController {
  const random = deps.random ?? Math.random;
  const arousal = createArousalTracker();
  const orgasm = createOrgasmDetector();
  const allows = new Map<string, boolean>();
  const changeListeners = createListeners<EdgingStatus>();
  const edgeListeners = createListeners<EdgeEvent>();
  const approachListeners = createListeners<ApproachEvent>();
  const orgasmListeners = createListeners<OrgasmEvent>();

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
  let gain = 1;
  let timer: unknown;
  let lastKey = "";
  let disposed = false;

  /** release is denied: a plugin says so, or none speaks and the setting is on */
  function armed(): boolean {
    if (allows.size > 0) return [...allows.values()].some((a) => !a);
    return deps.settings().enabled;
  }

  function status(): EdgingStatus {
    const s = deps.settings();
    return { armed: phase !== "off", phase, arousal: Math.round(arousal.value(deps.now()) * 100) / 100, threshold: s.threshold, gain, edges, peak: Math.round(peak * 100) / 100 };
  }

  function publish(): void {
    const s = status();
    // arousal changes all the time: listeners hear it at most in 5 % steps of the threshold
    const key = JSON.stringify([s.phase, s.gain, s.edges, s.threshold, Math.round((s.arousal / (s.threshold || 1)) * 20), Math.round(s.peak * 10)]);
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
      deps.setHeld(false);
      deps.setGain(null);
      publish();
      return;
    }
    const level = arousal.value(now);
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
      if (level > s.threshold) cooldownStart = now; // still there: the cooldown starts over
      if (now - cooldownStart >= cooldownMs) {
        phase = "resuming";
        resumedAt = now;
      }
    }

    const approachAt = s.nudgeShare * s.threshold;
    if (!(s.nudgeShare > 0 && s.nudgeShare < 1) || level < approachAt * REARM_SHARE) {
      approached = false;
    } else if (!approached && level >= approachAt && (phase === "running" || phase === "resuming") && deps.playing()) {
      approached = true;
      approachListeners.emit({ at: now, arousal: level, threshold: s.threshold, share: s.nudgeShare });
    }

    let ramp = 1;
    if (phase === "running" || phase === "resuming") {
      const since = resumedAt === undefined ? Infinity : now - resumedAt;
      ramp = s.rampMs > 0 ? clamp01(since / s.rampMs) : 1;
      if (level > s.threshold && since >= HOLDOFF_MS && deps.playing()) {
        phase = "cooldown";
        cooldownStart = now;
        cooldownMs = s.cooldownMs + Math.floor(clamp01(random()) * COOLDOWN_JITTER_MS);
        edges++;
        edgeListeners.emit({ at: now, arousal: level, threshold: s.threshold, edges });
      } else {
        phase = ramp < 1 ? "resuming" : "running";
      }
    }

    const holding = phase === "cooldown" || phase === "no-sensor";
    const raw = holding ? 0 : ramp * clamp01(1 - level / s.threshold);
    gain = Math.round(raw / GAIN_STEP) * GAIN_STEP;
    gain = Math.round(gain * 100) / 100;
    deps.setHeld(holding);
    deps.setGain(gain);
    publish();
    schedule();
  }

  return {
    reading(pressure, at) {
      if (disposed || !Number.isFinite(pressure)) return;
      const s = deps.settings();
      lastReadingAt = at;
      arousal.sample(pressure, at, s.threshold * MIN_PEAK_SHARE);
      peak = Math.max(peak, arousal.value(at));
      const found = orgasm.sample(pressure, at, {
        arousal: arousal.value(at),
        threshold: s.threshold,
        sustained: s.threshold * CLENCH_SHARE,
        minPeak: s.threshold * CLENCH_PEAK_SHARE,
      });
      if (found) orgasmListeners.emit({ at, allowed: phase === "off", rhythmic: found.rhythmic });
      if (phase === "off" && !armed()) publish(); // the arousal is shown also while edging is off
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
    resetPeak() {
      peak = 0;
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
    },
  };
}
