// The device contract every driver implements (Lovense in src/lovense/toy.ts,
// DG-Lab Coyote in src/coyote/). The sync engine produces DriveFrames per
// tick; the DeviceManager (manager.ts) fans them out to every device
// instance (one ToyDevice per instance, several per kind possible). Drivers
// own everything device specific: their own level scale, rate limits,
// packet cadence and safety caps. Input devices (sensors, src/civet/) use
// the same contract for connecting and status, output nothing and report
// readings instead (SensorDevice). Pure types, no runtime code.

import type { BleVibeKind } from "../blevibe/protocols.ts";
import type { BleStrokerKind } from "../blestroker/protocols.ts";
import type { IntifaceKind } from "../intiface/device.ts";

export type DeviceKind =
  | "lovense"
  | "coyote-v2"
  | "coyote-v3"
  | "tcode"
  | "piupiu"
  | "civet"
  | "shockspot"
  | BleVibeKind
  | BleStrokerKind
  | IntifaceKind;

/** What the script asks for at one instant, already multiplied by the hook gain. */
export interface DriveFrame {
  /** overall strength 0..1 */
  intensity: number;
  /** where the power sits between two channels: 0 = all A, 1 = all B, 0.5 = even */
  balance: number;
  /**
   * e-stim pulse frequency 0..1 of both channels, from a mapped script
   * channel (vibrators ignore it). Unset = nothing maps it: the device uses
   * its own fixed frequency.
   */
  speed?: number;
  /** explicit per-channel strengths 0..1 from mapped script axes; when set they replace intensity × balance for that channel */
  a?: number;
  b?: number;
  /** per-channel pulse frequency 0..1 from mapped script axes; wins over `speed` for that channel */
  speedA?: number;
  speedB?: number;
  /**
   * e-stim pulse shape 0..1 of both channels (Coyote 3.0: waveform
   * intensity, 2.0: pulse width), from a mapped script channel. Unset = the
   * device's own fixed shape.
   */
  shape?: number;
  /** per-channel pulse shape 0..1 from mapped script axes; wins over `shape` for that channel */
  shapeA?: number;
  shapeB?: number;
  /**
   * The hook gain (0..1) that intensity, a and b already contain. Informational:
   * never multiply by it again. Lets a driver keep a minimum level from
   * exceeding what the gain allows (the Lovense minLevel does).
   */
  gain?: number;
}

export interface DeviceStatus {
  connection: "disconnected" | "connecting" | "connected" | "error";
  device?: string;      // name / model for display
  battery?: number;     // 0..100
  message?: string;
  /** what is being output right now, for meters: per channel 0..1 of the device's own range */
  output?: { a: number; b?: number };
  /** the device needs calibration before it outputs anything (e-stim) */
  needsCalibration?: boolean;
  /**
   * What an input device measures right now, for display; set while it is
   * connected. Changes a few times per second at most: every reading goes to
   * SensorDevice.onReading().
   */
  sensor?: {
    /** kPa, rounded to 0.1; null before the first reading and when the readings stopped */
    pressure: number | null;
  };
}

export interface ToyDevice {
  readonly kind: DeviceKind;
  /**
   * Stable per physical device (e.g. the Bluetooth id). May be a getter: before
   * the first connect there is no physical device yet, and the value is then
   * the instance id (the kind for the first instance) or a remembered id from
   * an earlier visit.
   */
  readonly id: string;            // stable per physical device (e.g. Bluetooth id)
  connect(): Promise<void>;       // never rejects; call from a user gesture the first time
  disconnect(): void;             // outputs 0 first
  status(): DeviceStatus;
  onStatus(cb: (s: DeviceStatus) => void): () => void;
  /** called every ~50 ms while a scene plays; null = silence (paused, seeking, no script, stopped) */
  drive(frame: DriveFrame | null): void;
  /** one nudge burst (sharp, short); false when the device has no nudge or isn't calibrated for it */
  nudge(): boolean;
  /** a short feel-good test pulse */
  test(): void;
  /** output 0 immediately, keep the connection */
  stopNow(): void;
  /**
   * Optional: reconnect a device the browser granted on an earlier visit, without
   * a picker (no user gesture needed); quietly does nothing otherwise. Never
   * rejects. The manager calls it when an interactive scene opens, and to
   * retry a dropped link of a driver that doesn't set `selfReconnects`.
   */
  resume?(): Promise<void>;
  /**
   * Optional: true when the driver retries a dropped link on its own (the
   * Lovense driver does). Otherwise the manager retries with resume().
   */
  readonly selfReconnects?: boolean;
  /** Optional: release timers and listeners (the manager calls it on dispose and when the instance is removed). */
  dispose?(): void;
  /**
   * Optional: forget the physical device remembered for this instance (its
   * stored id), so nothing reconnects it any more. The manager calls it after
   * disconnect() when the user removes the instance. Calibrations stay.
   */
  forget?(): void;
  /**
   * Optional: what a script channel can be mapped to on this device, for the
   * scene tab (TCode: the preset's active axes L0, R0…; Coyote: a, b, balance,
   * intensity, speed; Lovense: intensity).
   */
  mappingTargets?(): readonly MappingTarget[];
  /** Optional: the mapping to use when the scene has no saved one for this device. */
  defaultMapping?(channels: readonly ScriptChannel[]): Record<string, ChannelMapping>;
  /** Optional: extra actions for the device menu (TCode: Home, Motion on/off). */
  actions?(): readonly DeviceAction[];
  /**
   * Optional: a React component (props: { device }) rendered on /toysync for
   * device-specific settings (TCode: preset, per-axis range / invert / speed).
   * Typed unknown to keep this file free of React types.
   */
  readonly settingsPanel?: unknown;
  /**
   * Optional: the scene's options for this device instance (the scene map's
   * `options`), for devices that get DriveFrames; undefined when the scene
   * has none or no scene is open. Self-timed devices get them in their
   * program instead.
   */
  setSceneOptions?(options: Readonly<Record<string, unknown>> | undefined): void;
  /**
   * Optional: a React component (props: { device, options, setOptions }) on
   * the scene tab for editing this device's per-scene options (Coyote: fixed
   * pulse frequency and shape). setOptions(undefined) removes them.
   */
  readonly sceneOptionsPanel?: unknown;
  /** Optional: a React component (props: { device, program }) for the scene tab (TCode: 3D preview). */
  readonly preview?: unknown;
  /**
   * Optional: the scene tab's Test button for one script channel (TCode: sweep
   * the axis the channel is mapped to through its mapped range). Uses the
   * device's current program; does nothing without one or when the channel is
   * off. Without it the tab falls back to test().
   */
  testChannel?(channelId: string): void;
}

// --- per-scene mapping and self-timed devices -------------------------------------------

/** One channel of the scene's funscript: "stroke" is the main axis, others use their axis/channel id. */
export interface ScriptChannel {
  id: string;
  /** positions 0..100 with the file's `range` applied, not inverted (raw script positions) */
  actions: readonly { at: number; pos: number }[];
  /**
   * Optional: the file marks this channel `inverted` (only ever set on the main
   * "stroke" channel; the parser already applies the per-axis flag of
   * embedded axes, together with their `range`). Kept as a flag, like TCode
   * Player did, so a driver can honour it.
   */
  inverted?: boolean;
}

/** How one script channel drives one device target. min/max are the 0..100 window the channel is lerped into. */
export interface ChannelMapping {
  /** a MappingTarget id of the device, or "off" (src/mapping/targets.ts: OFF_TARGET) */
  target: string;
  invert?: boolean;
  min?: number;
  max?: number;
}

export interface MappingTarget {
  id: string;
  label: string;
  /** for grouping in the picker, e.g. "Linear", "Rotation", "Auxiliary" */
  group?: string;
}

export interface DeviceAction {
  id: string;
  label: string;
  run(): void;
}

export type PlaybackEvent = "play" | "pause" | "seek" | "ended" | "scene";

/** Live playback for drivers that time their own output (TCode sends frames every ~10–20 ms). */
export interface PlaybackClock {
  /** the scene's script time in ms now: video time × 1000 plus the scene offset and the latency setting (× rate); undefined without a video */
  scriptMs(): number | undefined;
  /** the video is playing (not paused, ended, seeking or waiting) */
  playing(): boolean;
  /**
   * the playback rate, 1 = normal speed (edging slows the video down). Script
   * time passes `rate` times as fast as real time: a driver that extrapolates
   * between reads, or looks a fixed real time ahead, multiplies by it.
   * Absent = always 1.
   */
  rate?(): number;
  /** returns an unsubscribe */
  onChange(cb: (e: PlaybackEvent) => void): () => void;
}

/** What a self-timed device gets for the open scene. */
export interface DeviceProgram {
  sceneId: string;
  clock: PlaybackClock;
  /** every channel of the scene's funscript */
  channels: readonly ScriptChannel[];
  /** this device's mapping for the scene: channel id → mapping (a channel absent here isn't used by this device) */
  mapping: Readonly<Record<string, ChannelMapping>>;
  /** per-scene options for this device kind (e.g. TCode "generate") */
  options?: Readonly<Record<string, unknown>>;
  /** the hook gain now, 0..1 (informational) */
  gain(): number;
}

/**
 * Devices that read the script and the clock themselves instead of receiving
 * DriveFrames (the manager never calls drive() on them with frames; it calls
 * setProgram when a scene opens, its mapping changes or it closes).
 */
export interface SelfTimedDevice extends ToyDevice {
  readonly selfTimed: true;
  /** the open scene's program, or null when no scene is open or it has no script */
  setProgram(program: DeviceProgram | null): void;
}

/** One measurement of an input device. */
export interface SensorReading {
  /** kPa, relative to the sensor's zero */
  pressure: number;
  /** when it arrived, on the driver context's clock (performance.now() in the page), ms */
  at: number;
}

/**
 * Input devices: they measure instead of outputting (the DG-Lab Civet edging
 * sensor reports a pressure). They connect, reconnect, are named and removed
 * like any device; drive(), nudge(), test() and stopNow() do nothing, they
 * get no mapping, and the pages show their reading instead of output meters.
 */
export interface SensorDevice extends ToyDevice {
  readonly sensor: true;
  /** the last reading; undefined while not connected and before the first one */
  reading(): SensorReading | undefined;
  /** every reading as it arrives (the Civet: one every 100 ms); returns an unsubscribe */
  onReading(cb: (r: SensorReading) => void): () => void;
}

/** E-stim style devices also implement this for the calibration page. */
export interface CalibratableDevice extends ToyDevice {
  readonly channels: readonly ("a" | "b")[];
  /** stored calibration (per channel), undefined = not calibrated */
  calibration(): Calibration | undefined;
  setCalibration(c: Calibration | undefined): void;
  /**
   * Calibration probe: output this raw device level on one channel while `active` is true
   * ("hold to output" — the page calls it with active=false on release / blur / unmount).
   * kind "steady" = feel-good waveform, "burst" = the sharp nudge waveform.
   * Never exceeds the device's absolute maximum.
   *
   * While the button is held the page calls this about every 50 ms with
   * active=true and a level that ramps from 0 up to the chosen level over
   * ~1 s; one final call with active=false (level 0) ends it.
   */
  probe(channel: "a" | "b", level: number, kind: "steady" | "burst", active: boolean): void;
  /** the raw level range of one channel, e.g. { min: 0, max: 200 } */
  levelRange(): { min: number; max: number };
}

export interface ChannelCalibration {
  /** raw device levels */
  firstFelt: number;
  comfortMax: number;   // > firstFelt; script output lives in [firstFelt, comfortMax]
  nudge: number;        // > comfortMax
  hardMax: number;      // >= nudge; nothing ever exceeds it
}
export type Calibration = { a: ChannelCalibration; b?: ChannelCalibration; updatedAt: string };
