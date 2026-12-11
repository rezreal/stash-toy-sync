// A recording of a session with the pressure sensor, for finding good edging
// defaults from real readings: every reading with the density at that
// moment, every contraction counted, what edging did, and marks the wearer
// set ("I'm at the edge now"). Times are ms since the recording started.
// Nothing about the scene or the person is in it. Pure.

export const RECORDING_FORMAT = "toysync-edging-recording";
/** a recording stops by itself after this long */
export const RECORDING_MAX_MS = 60 * 60_000;

export interface RecordingSettings {
  /** contractions per minute at the edge */
  density: number;
  windowSec: number;
  cooldownSec: number;
  rampSec: number;
  nudgePercent: number;
  slowest: number;
}

export interface RecordingEvent {
  ms: number;
  kind: "edge" | "approach" | "orgasm" | "phase";
  [key: string]: unknown;
}

export interface RecordingFile {
  format: typeof RECORDING_FORMAT;
  version: 1;
  /** when it started (ISO, the computer's clock) */
  started: string;
  durationMs: number;
  /** it ran into RECORDING_MAX_MS and stopped there */
  truncated: boolean;
  settings: RecordingSettings;
  /** what each entry of `readings` holds */
  columns: ["ms", "kPa", "perMinute"];
  readings: [number, number, number][];
  /** [ms, rise in kPa] */
  contractions: [number, number][];
  /** ms of every mark */
  marks: number[];
  events: RecordingEvent[];
}

export interface RecordingSummary {
  active: boolean;
  ms: number;
  readings: number;
  contractions: number;
  marks: number;
  truncated: boolean;
}

export interface Recorder {
  /** start a new recording at `at` ms (the readings' clock); what came before is dropped */
  start(at: number, started: Date, settings: RecordingSettings): void;
  /** stop at `at` ms and return the recording; undefined if none was running */
  stop(at: number): RecordingFile | undefined;
  active(): boolean;
  reading(pressure: number, at: number, density: number): void;
  contraction(at: number, height: number): void;
  event(kind: RecordingEvent["kind"], at: number, data?: Record<string, unknown>): void;
  mark(at: number): void;
  summary(at: number): RecordingSummary;
}

const round = (v: number, places: number) => {
  const f = 10 ** places;
  return Math.round(v * f) / f;
};

export function createRecorder(maxMs = RECORDING_MAX_MS): Recorder {
  let file: RecordingFile | undefined;
  let t0 = 0;

  /** ms since the start, or undefined when not recording (or past the end) */
  function rel(at: number): number | undefined {
    if (!file || file.truncated) return undefined;
    const ms = Math.max(0, Math.round(at - t0));
    if (ms > maxMs) {
      file.truncated = true;
      file.durationMs = maxMs;
      return undefined;
    }
    return ms;
  }

  return {
    start(at, started, settings) {
      t0 = at;
      file = {
        format: RECORDING_FORMAT,
        version: 1,
        started: started.toISOString(),
        durationMs: 0,
        truncated: false,
        settings: { ...settings },
        columns: ["ms", "kPa", "perMinute"],
        readings: [],
        contractions: [],
        marks: [],
        events: [],
      };
    },
    stop(at) {
      const f = file;
      if (!f) return undefined;
      if (!f.truncated) f.durationMs = Math.max(0, Math.min(maxMs, Math.round(at - t0)));
      file = undefined;
      return f;
    },
    active: () => file !== undefined,
    reading(pressure, at, density) {
      const ms = rel(at);
      if (ms === undefined || !Number.isFinite(pressure)) return;
      file!.readings.push([ms, round(pressure, 2), round(Number.isFinite(density) ? density : 0, 1)]);
    },
    contraction(at, height) {
      const ms = rel(at);
      if (ms !== undefined) file!.contractions.push([ms, round(height, 2)]);
    },
    event(kind, at, data = {}) {
      const ms = rel(at);
      if (ms !== undefined) file!.events.push({ ...data, ms, kind });
    },
    mark(at) {
      const ms = rel(at);
      if (ms !== undefined) file!.marks.push(ms);
    },
    summary(at) {
      if (!file) return { active: false, ms: 0, readings: 0, contractions: 0, marks: 0, truncated: false };
      rel(at);
      return {
        active: true,
        ms: file.truncated ? file.durationMs : Math.max(0, Math.round(at - t0)),
        readings: file.readings.length,
        contractions: file.contractions.length,
        marks: file.marks.length,
        truncated: file.truncated,
      };
    },
  };
}

/** a file name for a recording: toysync-edging-2026-12-11-0130.json (local time) */
export function recordingFileName(started: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `toysync-edging-${started.getFullYear()}-${p(started.getMonth() + 1)}-${p(started.getDate())}-${p(started.getHours())}${p(started.getMinutes())}.json`;
}

/** m:ss */
export function durationText(ms: number): string {
  const s = Math.floor(Math.max(0, ms) / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
