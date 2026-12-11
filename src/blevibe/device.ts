// One Bluetooth LE vibrator of a family in protocols.ts: the shared link
// (src/ble/link.ts: picker, resume, reconnect, claims, write queue) plus the
// Lovense driver's rate-limited sender for the level: only changes, at most
// one write per 100 ms, never overlapping, the wanted level resent on a fresh
// link, and every keepAliveMs for toys that stop on their own.
import { createBleLink, type BleLinkOptions, type LinkStatus } from "../ble/link.ts";
import { createLevelSender, DEFAULT_MIN_INTERVAL_MS, type LevelSender } from "../lovense/sender.ts";
import { createListeners, defaultNow, GLOBAL_TIMERS } from "../util/timers.ts";
import { toVariantLevel, type BleVibeProtocol, type Variant } from "./protocols.ts";

export { deviceKey, msgNotChosen, writeTo } from "../ble/link.ts";

export interface BleVibeStatus extends LinkStatus {
  /** the level last sent, 0..1 of the toy's range, while connected */
  level?: number;
}

export interface BleVibeDeviceOptions extends Omit<BleLinkOptions<Variant>, "protocol"> {
  protocol: BleVibeProtocol<any>;
  now?: () => number;
  minIntervalMs?: number;
}

export interface BleVibeDevice {
  connect(): Promise<void>;
  resume(): Promise<void>;
  /** sends level 0, closes the link and stops reconnecting; never rejects */
  disconnect(): Promise<void>;
  /** the wanted level, 0..1 of the toy's range */
  setLevel(fraction: number): void;
  idle(): Promise<void>;
  /** best effort, immediate 0 outside the queue (page unload) */
  stopNow(): void;
  status(): BleVibeStatus;
  onStatus(cb: (s: BleVibeStatus) => void): () => void;
  deviceId(): string | undefined;
  forget(): void;
  release(): void;
}

/** the sender's scale: levels are 0..255 there, each family clamps to its own maximum when encoding */
const SENDER_MAX = 255;

export function createBleVibeDevice(opts: BleVibeDeviceOptions): BleVibeDevice {
  const proto = opts.protocol;
  const timers = opts.timers ?? GLOBAL_TIMERS;
  const link = createBleLink<Variant>({ ...opts, timers });
  const statuses = createListeners<BleVibeStatus>();
  /** the wanted level, 0..1 */
  let fraction = 0;
  let keepAliveTimer: unknown;
  let lastEmitted = "";

  const sender: LevelSender = createLevelSender<number>({
    write: (level): Promise<void> => {
      const v = link.variant();
      return link.enqueue(proto.encode(Math.min(level, v.maxLevel), v, sender.sent()));
    },
    encode: (level) => level,
    maxLevel: SENDER_MAX,
    timers,
    now: opts.now ?? defaultNow,
    minIntervalMs: opts.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS,
  });

  function status(): BleVibeStatus {
    const out: BleVibeStatus = link.status();
    if (out.connection === "connected") out.level = (sender.sent() ?? 0) / link.variant().maxLevel;
    return out;
  }
  function emit(): void {
    const s = status();
    const key = JSON.stringify(s);
    if (key === lastEmitted) return;
    lastEmitted = key;
    statuses.emit(s);
  }

  function stopKeepAlive(): void {
    if (keepAliveTimer !== undefined) timers.clearTimeout(keepAliveTimer);
    keepAliveTimer = undefined;
  }
  function scheduleKeepAlive(): void {
    const ms = proto.keepAliveMs;
    if (!ms) return;
    keepAliveTimer = timers.setTimeout(() => {
      keepAliveTimer = undefined;
      if (!link.ready()) return;
      // forget what the toy has: the sender writes the wanted level again
      sender.reset();
      scheduleKeepAlive();
    }, ms);
  }

  sender.onSent(() => emit());
  link.onStatus((s) => {
    if (s.connection !== "connected") {
      sender.setEnabled(false);
      stopKeepAlive();
    }
    emit();
  });
  link.onUp(() => {
    // a fresh link: send the wanted level even when it is 0, so the toy starts in step
    sender.reset();
    sender.set(toVariantLevel(fraction, link.variant()));
    sender.setEnabled(true);
    stopKeepAlive();
    scheduleKeepAlive();
  });

  return {
    connect: () => link.connect(),
    resume: () => link.resume(),
    disconnect() {
      fraction = 0;
      sender.set(0);
      sender.setEnabled(false);
      stopKeepAlive();
      return link.disconnect((v) => proto.encode(0, v, sender.sent()));
    },
    setLevel(f) {
      fraction = Number.isFinite(f) ? Math.max(0, Math.min(1, f)) : 0;
      sender.set(toVariantLevel(fraction, link.variant()));
    },
    idle: () => sender.idle(),
    stopNow() {
      fraction = 0;
      sender.set(0);
      link.writeNow(proto.encode(0, link.variant(), sender.sent()));
    },
    status,
    onStatus: (cb) => statuses.add(cb),
    deviceId: () => link.deviceId(),
    forget: () => link.forget(),
    release: () => link.release(),
  };
}
