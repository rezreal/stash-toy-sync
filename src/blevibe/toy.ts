// A Bluetooth LE vibrator of a family in protocols.ts as a ToyDevice (one
// kind per family: "wevibe", "svakom", …). Same output rule as the Lovense
// toy, on the toy's own scale instead of 0..20:
//   level = intensity × Strength, raised to Minimum level / 20 while the
//   intensity is above 0, never above Strength × gain,
// then rounded to the model's steps (We-Vibe 0–15, Svakom 0–10, …).
// Strength is a hard cap on everything, including Test. These toys ignore
// balance, speed and the direct channels; they have no nudge.
import { instanceClaims } from "../devices/claims.ts";
import { instanceStorageKey } from "../devices/instances.ts";
import type { DriverContext } from "../devices/registry.ts";
import type { DeviceKind, DeviceStatus, DriveFrame, ToyDevice } from "../devices/types.ts";
import { MAX_LEVEL } from "../lovense/protocol.ts";
import { INTENSITY_EPSILON, TEST_LEVEL, TEST_MS } from "../lovense/toy.ts";
import { driveDefaultMapping, VIBRATOR_TARGETS } from "../mapping/targets.ts";
import { createBleVibeDevice, deviceKey, type BleVibeDevice, type BleVibeDeviceOptions, type BleVibeStatus } from "./device.ts";
import type { BleVibeProtocol } from "./protocols.ts";

/** the generic status for a device status */
export function toDeviceStatus(p: { label: string }, s: BleVibeStatus): DeviceStatus {
  const out: DeviceStatus = { connection: s.connection };
  if (s.device) out.device = s.device;
  else if (s.connection === "connected") out.device = `${p.label} toy`;
  if (s.battery !== undefined) out.battery = s.battery;
  if (s.message) out.message = s.message;
  if (s.connection === "connected") out.output = { a: s.level ?? 0 };
  return out;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : Number.isFinite(v) ? v : 0);

/**
 * The wanted level 0..1 for a frame intensity (gain already applied), the
 * Lovense rule without its 0..20 rounding: intensity × strength, raised to
 * minLevel / 20 while the intensity is above 0, never above strength × gain;
 * 0 when the strength or the gain is 0.
 */
export function vibeFraction(intensity: number, p: { strength: number; minLevel: number; gain?: number }): number {
  const i = clamp01(intensity);
  const strength = clamp01(p.strength / 100);
  const gain = clamp01(p.gain ?? 1);
  if (i < INTENSITY_EPSILON || strength <= 0 || gain <= 0) return 0;
  const cap = strength * gain;
  const min = Math.min(Math.max(0, p.minLevel) / MAX_LEVEL, cap);
  return Math.min(strength, Math.max(i * strength, min));
}

export interface BleVibeToy extends ToyDevice {
  readonly kind: DeviceKind;
  /** the level last asked of the toy, 0..1 */
  level(): number;
}

export interface BleVibeToyOptions {
  device?: BleVibeDevice;
  deviceOptions?: Partial<BleVibeDeviceOptions>;
}

export function createBleVibeToy(p: BleVibeProtocol<any>, ctx: DriverContext, opts: BleVibeToyOptions = {}): BleVibeToy {
  const inst = ctx.instance;
  const dev =
    opts.device ??
    createBleVibeDevice({
      protocol: p,
      timers: ctx.timers,
      now: ctx.now,
      storageKey: instanceStorageKey(deviceKey(p), inst),
      claims: instanceClaims(ctx.claims, inst?.id ?? p.kind),
      nameFallback: !inst || inst.ordinal <= 1,
      ...opts.deviceOptions,
    });
  return createVibeToy(p, ctx, dev);
}

/**
 * A vibrator ToyDevice on any level backend (a Bluetooth family here, an
 * Intiface device in src/intiface): the level rule, Test, Stop.
 */
export function createVibeToy(p: { kind: DeviceKind; label: string }, ctx: DriverContext, dev: BleVibeDevice): BleVibeToy {
  const inst = ctx.instance;
  const first = !inst || inst.ordinal <= 1;
  let frame: DriveFrame | null = null;
  let testUntil = -Infinity;
  let testTimer: unknown;
  let level = 0;

  function wanted(): number {
    const s = ctx.settings();
    if (ctx.now() < testUntil) return vibeFraction(TEST_LEVEL / MAX_LEVEL, { strength: s.strength, minLevel: 0 });
    if (!frame) return 0;
    return vibeFraction(frame.intensity, { strength: s.strength, minLevel: s.minLevel, gain: frame.gain ?? 1 });
  }
  function apply(): void {
    level = wanted();
    dev.setLevel(level);
  }
  function cancelTest(): void {
    testUntil = -Infinity;
    if (testTimer !== undefined) ctx.timers.clearTimeout(testTimer);
    testTimer = undefined;
  }
  const stopSettings = ctx.onSettings(() => apply());

  return {
    kind: p.kind,
    get id() {
      return dev.deviceId() ?? (first ? p.kind : inst.id);
    },
    selfReconnects: true,
    connect: () => dev.connect(),
    resume: () => dev.resume(),
    disconnect() {
      cancelTest();
      frame = null;
      level = 0;
      void dev.disconnect();
    },
    status: () => toDeviceStatus(p, dev.status()),
    onStatus: (cb) => dev.onStatus((s) => cb(toDeviceStatus(p, s))),
    drive(f) {
      frame = f;
      apply();
    },
    nudge: () => false,
    mappingTargets: () => VIBRATOR_TARGETS,
    defaultMapping: (channels) => driveDefaultMapping(channels, ctx.settings().axisMap, ["intensity"]),
    test() {
      cancelTest();
      testUntil = ctx.now() + TEST_MS;
      testTimer = ctx.timers.setTimeout(() => {
        testTimer = undefined;
        testUntil = -Infinity;
        apply();
      }, TEST_MS);
      apply();
    },
    stopNow() {
      cancelTest();
      frame = null;
      level = 0;
      dev.stopNow();
    },
    level: () => level,
    forget: () => dev.forget(),
    dispose() {
      cancelTest();
      stopSettings();
      dev.release();
    },
  };
}
