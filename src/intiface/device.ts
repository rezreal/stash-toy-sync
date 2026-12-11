// Toys connected through Intiface Central, as two device kinds:
//   "intiface"         a vibrator: DriveFrames → the Lovense level rule
//                      (src/blevibe/toy.ts) → ScalarCmd on every Vibrate /
//                      Oscillate actuator, only changes, at most every 100 ms
//   "intiface-stroker" a stroker: self-timed like the Bluetooth strokers
//                      (src/blestroker/device.ts) → LinearCmd per script point
// Each instance binds one toy of the server's list: the one it used last
// time (remembered by name), else the first one that can do its job and no
// other instance holds. All instances share one connection per server
// address (client.ts). Intiface does the Bluetooth part, so this covers
// every toy Intiface supports, Satisfyer, Lelo, JoyHub and OSSM included.
import type { LinkStatus } from "../ble/link.ts";
import { createStroker, type BleStrokerDevice, type StrokerBackend } from "../blestroker/device.ts";
import type { BleVibeDevice, BleVibeStatus } from "../blevibe/device.ts";
import { createVibeToy, type BleVibeToy } from "../blevibe/toy.ts";
import { instanceClaims, type InstanceClaims } from "../devices/claims.ts";
import { instanceStorageKey } from "../devices/instances.ts";
import type { DriverContext } from "../devices/registry.ts";
import type { StorageLike } from "../lovense/device.ts";
import { createLevelSender, type LevelSender } from "../lovense/sender.ts";
import { createListeners } from "../util/timers.ts";
import { sharedClient, type ButtplugClient } from "./client.ts";
import { canStroke, canVibrate, deviceLabel, linearCmd, msg, vibrateCmd, type IntifaceDevice } from "./protocol.ts";

export type IntifaceKind = "intiface" | "intiface-stroker";

export const INTIFACE_VIBE = { kind: "intiface" as const, label: "Intiface vibrator" };
export const INTIFACE_STROKER = { kind: "intiface-stroker" as const, label: "Intiface stroker" };
export const BATTERY_POLL_MS = 60_000;
export const MIN_INTERVAL_MS = 100;
/** the sender's scale for 0..1 */
const FINE = 1000;

export interface BindingOptions {
  /** the client for a server address; default the page-wide shared one */
  client?: (url: string) => ButtplugClient;
  storage?: StorageLike | null;
  claims?: InstanceClaims;
}

/** which toy of the server an instance uses, and the instance's connection state */
export interface Binding {
  connect(): Promise<void>;
  resume(): Promise<void>;
  disconnect(): Promise<void>;
  ready(): boolean;
  device(): IntifaceDevice | undefined;
  client(): ButtplugClient | undefined;
  status(): LinkStatus;
  onStatus(cb: (s: LinkStatus) => void): () => void;
  onUp(cb: () => void): () => void;
  /** a toy is about to be let go (disconnect): last commands go out first */
  onBeforeRelease(cb: (d: IntifaceDevice, c: ButtplugClient) => void): () => void;
  deviceId(): string | undefined;
  forget(): void;
  release(): void;
}

function defaultStorage(): StorageLike | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

export function createBinding(
  kind: IntifaceKind,
  can: (d: IntifaceDevice) => boolean,
  what: string,
  ctx: DriverContext,
  opts: BindingOptions = {},
): Binding {
  const inst = ctx.instance;
  const storage = opts.storage === null ? undefined : (opts.storage ?? defaultStorage());
  const key = instanceStorageKey(`toysync.${kind}.device`, inst);
  const claims = opts.claims ?? instanceClaims(ctx.claims, inst?.id ?? kind);
  const clientFor = opts.client ?? ((url: string) => sharedClient(url, { timers: ctx.timers }));
  const statuses = createListeners<LinkStatus>();
  const ups = createListeners<void>();
  const befores = createListeners<[IntifaceDevice, ButtplugClient]>();

  let wanted = false;
  let client: ButtplugClient | undefined;
  let unsub: (() => void)[] = [];
  let dev: IntifaceDevice | undefined;
  let claimed: string | undefined;
  let battery: number | undefined;
  let batteryTimer: unknown;
  let lastEmitted = "";

  const remembered = () => {
    try {
      return storage?.getItem(key) || undefined;
    } catch {
      return undefined;
    }
  };
  const remember = (name: string | undefined) => {
    try {
      if (name) storage?.setItem(key, name);
      else storage?.removeItem(key);
    } catch {
      // not remembered
    }
  };
  const claimKey = (c: ButtplugClient, d: IntifaceDevice) => `intiface:${c.url}#${d.index}`;

  function status(): LinkStatus {
    if (!wanted || !client) return { connection: "disconnected" };
    const cs = client.status();
    if (cs.connection !== "connected") {
      const out: LinkStatus = { connection: cs.connection === "disconnected" ? "connecting" : cs.connection };
      if (cs.message) out.message = cs.message;
      return out;
    }
    if (!dev) {
      return {
        connection: "connecting",
        message: `Connected to ${cs.server ?? "Intiface"}. Waiting for a toy that can ${what}: turn it on (Intiface is scanning), or connect it in Intiface Central.`,
      };
    }
    const out: LinkStatus = { connection: "connected", device: deviceLabel(dev) };
    if (battery !== undefined) out.battery = battery;
    return out;
  }
  function emit(): void {
    const s = status();
    const k = JSON.stringify(s);
    if (k === lastEmitted) return;
    lastEmitted = k;
    statuses.emit(s);
  }

  function letGo(): void {
    if (claimed !== undefined) claims.release(claimed);
    claimed = undefined;
    dev = undefined;
    battery = undefined;
    if (batteryTimer !== undefined) ctx.timers.clearTimeout(batteryTimer);
    batteryTimer = undefined;
  }

  function readBattery(): void {
    const c = client;
    const d = dev;
    if (!c || !d || d.batterySensor === undefined) return;
    c.request("SensorReadCmd", { DeviceIndex: d.index, SensorIndex: d.batterySensor, SensorType: "Battery" })
      .then((r) => {
        const v = Array.isArray(r.Data) ? Number(r.Data[0]) : NaN;
        if (Number.isFinite(v) && dev === d) {
          battery = Math.max(0, Math.min(100, Math.round(v)));
          emit();
        }
      })
      .catch(() => undefined);
    batteryTimer = ctx.timers.setTimeout(readBattery, BATTERY_POLL_MS);
  }

  /** binds a toy when there is none (or the bound one is gone) */
  function bind(silent: boolean): void {
    const c = client;
    if (!c || !wanted) return;
    const list = c.devices();
    if (dev && list.some((d) => d.index === dev!.index && d.name === dev!.name)) return emit();
    if (dev) letGo();
    const free = (d: IntifaceDevice) => can(d) && claims.heldByOther(claimKey(c, d)) === undefined;
    const name = remembered();
    const pick = list.find((d) => free(d) && (d.name === name || d.displayName === name)) ?? (silent && name ? undefined : list.find(free));
    if (pick && claims.claim(claimKey(c, pick))) {
      claimed = claimKey(c, pick);
      dev = pick;
      remember(pick.displayName || pick.name);
      emit();
      ups.emit();
      readBattery();
      return;
    }
    emit();
  }

  function attach(silent: boolean): void {
    const url = ctx.settings().intifaceUrl;
    if (client && client.url === url) return;
    detach();
    client = clientFor(url);
    client.acquire();
    unsub = [
      client.onStatus((s) => {
        if (s.connection !== "connected") letGo();
        emit();
      }),
      client.onDevices(() => bind(silent)),
    ];
    if (client.status().connection === "connected") bind(silent);
    emit();
  }

  function detach(): void {
    for (const u of unsub) u();
    unsub = [];
    if (dev && client) befores.emit([dev, client]);
    letGo();
    client?.release();
    client = undefined;
  }

  const stopSettings = ctx.onSettings(() => {
    if (wanted) attach(false);
  });

  return {
    async connect() {
      wanted = true;
      attach(false);
    },
    async resume() {
      if (wanted || !remembered()) return;
      wanted = true;
      attach(true);
    },
    async disconnect() {
      wanted = false;
      detach();
      emit();
    },
    ready: () => wanted && !!dev && client?.status().connection === "connected",
    device: () => dev,
    client: () => client,
    status,
    onStatus: (cb) => statuses.add(cb),
    onUp: (cb) => ups.add(cb),
    onBeforeRelease: (cb) => befores.add(([d, c]) => cb(d, c)),
    deviceId: () => {
      const n = dev ? dev.displayName || dev.name : remembered();
      return n ? `intiface:${n}` : undefined;
    },
    forget: () => remember(undefined),
    release() {
      stopSettings();
      wanted = false;
      detach();
    },
  };
}

const stopCmd = (d: IntifaceDevice) => (id: number) => msg("StopDeviceCmd", { Id: id, DeviceIndex: d.index });

/** the level backend of an Intiface vibrator (BleVibeDevice contract) */
export function createIntifaceVibeDevice(ctx: DriverContext, opts: BindingOptions = {}): BleVibeDevice {
  const b = createBinding("intiface", canVibrate, "vibrate", ctx, opts);
  const statuses = createListeners<BleVibeStatus>();
  let fraction = 0;
  let lastEmitted = "";
  const sender: LevelSender = createLevelSender<number>({
    write: (level): Promise<void> => {
      const c = b.client();
      const d = b.device();
      if (!c || !d) return Promise.reject(new Error("no toy"));
      return (c.send((id) => vibrateCmd(id, d, level / FINE)) ?? Promise.resolve()).then(() => undefined);
    },
    encode: (level) => level,
    maxLevel: FINE,
    timers: ctx.timers,
    now: ctx.now,
    minIntervalMs: MIN_INTERVAL_MS,
  });
  function status(): BleVibeStatus {
    const out: BleVibeStatus = b.status();
    if (out.connection === "connected") out.level = (sender.sent() ?? 0) / FINE;
    return out;
  }
  function emit(): void {
    const s = status();
    const k = JSON.stringify(s);
    if (k === lastEmitted) return;
    lastEmitted = k;
    statuses.emit(s);
  }
  sender.onSent(() => emit());
  b.onStatus((s) => {
    if (s.connection !== "connected") sender.setEnabled(false);
    emit();
  });
  b.onUp(() => {
    sender.reset();
    sender.set(Math.round(fraction * FINE));
    sender.setEnabled(true);
  });
  b.onBeforeRelease((d, c) => {
    c.send(stopCmd(d))?.catch(() => undefined);
  });
  return {
    connect: () => b.connect(),
    resume: () => b.resume(),
    disconnect() {
      fraction = 0;
      sender.set(0);
      sender.setEnabled(false);
      return b.disconnect();
    },
    setLevel(f) {
      fraction = Number.isFinite(f) ? Math.max(0, Math.min(1, f)) : 0;
      sender.set(Math.round(fraction * FINE));
    },
    idle: () => sender.idle(),
    stopNow() {
      fraction = 0;
      sender.set(0);
      const c = b.client();
      const d = b.device();
      if (c && d) c.send(stopCmd(d))?.catch(() => undefined);
    },
    status,
    onStatus: (cb) => statuses.add(cb),
    deviceId: () => b.deviceId(),
    forget: () => b.forget(),
    release: () => b.release(),
  };
}

export function createIntifaceVibe(ctx: DriverContext, opts: BindingOptions = {}): BleVibeToy {
  return createVibeToy(INTIFACE_VIBE, ctx, createIntifaceVibeDevice(ctx, opts));
}

export function createIntifaceStroker(ctx: DriverContext, opts: BindingOptions = {}): BleStrokerDevice {
  const b = createBinding("intiface-stroker", canStroke, "stroke", ctx, opts);
  b.onBeforeRelease((d, c) => {
    c.send(stopCmd(d))?.catch(() => undefined);
  });
  const backend: StrokerBackend = {
    connect: () => b.connect(),
    resume: () => b.resume(),
    disconnect: () => b.disconnect(),
    ready: () => b.ready(),
    move(to, ms) {
      const c = b.client();
      const d = b.device();
      if (!c || !d) return undefined;
      return c.send((id) => linearCmd(id, d, to, ms))?.then(() => undefined);
    },
    minIntervalMs: MIN_INTERVAL_MS,
    status: () => b.status(),
    onStatus: (cb) => b.onStatus(cb),
    onUp: (cb) => b.onUp(cb),
    deviceId: () => b.deviceId(),
    forget: () => b.forget(),
    release: () => b.release(),
  };
  return createStroker(INTIFACE_STROKER, ctx, backend);
}
