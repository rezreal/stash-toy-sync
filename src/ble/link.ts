// The Web Bluetooth link to one toy of a family in src/blevibe or
// src/blestroker: pick (or reuse) the toy, connect GATT, find the command
// characteristic, send the family's start commands, keep the link up while it
// is wanted, and queue writes so they never overlap. Same behaviour as
// src/lovense/device.ts: connect() never rejects, a granted toy reconnects
// without a picker (resume), a dropped link is retried while wanted, writes
// that keep failing drop and redo the link, and toys another instance holds
// are never taken (claims). What to write and when is up to the device on
// top (levels: blevibe/device.ts, moves: blestroker/device.ts).
import type { Bluetooth, BluetoothDevice, BluetoothRemoteGATTCharacteristic, BluetoothRemoteGATTService } from "../lovense/bluetooth.d.ts";
import { bluetoothAvailable, MSG_INSECURE, MSG_NO_ADAPTER, MSG_NO_BLUETOOTH, MSG_PERMISSION_DENIED, MSG_POLICY } from "../lovense/device.ts";
import type { StorageLike } from "../lovense/device.ts";
import { createListeners, GLOBAL_TIMERS, type Timers } from "../util/timers.ts";
import { alreadyConnectedMessage, NO_CLAIMS, type InstanceClaims } from "../devices/claims.ts";
import { BATTERY_LEVEL, BATTERY_SERVICE, matchesName, requestOptions, type BleProtocolBase, type BleWrite, type Variant } from "./protocol.ts";

export type Connection = "disconnected" | "connecting" | "connected" | "error";

export interface LinkStatus {
  connection: Connection;
  /** the toy's Bluetooth name */
  device?: string;
  /** percent, from the standard battery service when the toy has one */
  battery?: number;
  message?: string;
}

export interface BleLinkOptions<V extends Variant> {
  protocol: BleProtocolBase<V>;
  /** default navigator.bluetooth */
  bluetooth?: Bluetooth;
  timers?: Timers;
  /** remembers the chosen device id; null = don't. Default localStorage */
  storage?: StorageLike | null;
  /** where the chosen device id is remembered; default deviceKey(protocol) */
  storageKey?: string;
  claims?: InstanceClaims;
  /** with nothing remembered, take an already-granted toy with a matching name (default true; the first instance only) */
  nameFallback?: boolean;
  reconnectDelaysMs?: number[];
  secureContext?: boolean;
  batteryPollMs?: number;
  writeTimeoutMs?: number;
}

export interface BleLink<V extends Variant> {
  /** pick (needs a user gesture) or reuse the toy and connect; never rejects */
  connect(): Promise<void>;
  /** connect a toy granted on an earlier visit, without a picker; quietly does nothing otherwise */
  resume(): Promise<void>;
  /** writes `last` (if linked), closes the link and stops reconnecting; never rejects */
  disconnect(last?: (v: V) => BleWrite[]): Promise<void>;
  /** queues writes behind the ones in flight; rejects when not linked or a write fails */
  enqueue(writes: readonly BleWrite[]): Promise<void>;
  /** best effort, immediate writes to TX outside the queue (page unload) */
  writeNow(writes: readonly BleWrite[]): void;
  /** linked and ready for writes */
  ready(): boolean;
  /** the variant of the toy (the family's default before the first connect) */
  variant(): V;
  status(): LinkStatus;
  onStatus(cb: (s: LinkStatus) => void): () => void;
  /** called each time a fresh link is up (after the start commands) */
  onUp(cb: () => void): () => void;
  deviceId(): string | undefined;
  forget(): void;
  release(): void;
}

/** where the first instance of a family remembers its toy */
export const deviceKey = (p: BleProtocolBase<any>) => `toysync.${p.kind}.device`;
export const DEFAULT_RECONNECT_DELAYS_MS = [500, 1000, 2000, 3000, 5000];
export const DEFAULT_BATTERY_POLL_MS = 60_000;
export const WRITE_TIMEOUT_MS = 2000;
export const WRITE_FAILS_RELINK = 3;
export const STOP_WRITE_TIMEOUT_MS = 500;

export const msgNotChosen = (p: BleProtocolBase<any>) =>
  `No toy chosen. Turn the toy on, close the ${p.label} app (a toy connected to an app is invisible to the browser) ` +
  "and pick it from the browser's Bluetooth list.";
export const MSG_NEEDS_CLICK = "Click Connect to choose the toy: the browser shows its Bluetooth picker only after a click.";
export const MSG_PICK_AGAIN = "The browser hasn't granted this toy's services to the site yet. Click Connect and pick the toy again.";
export const msgNoService = (p: BleProtocolBase<any>) =>
  `No ${p.label} command service found on this device. Is it a ${p.label} toy? If it is, click Connect and pick it again; ` +
  "this model may use a protocol this plugin doesn't know yet.";

function errName(e: unknown): string {
  return typeof e === "object" && e !== null && "name" in e ? String((e as { name: unknown }).name) : "";
}
function errMessage(e: unknown): string {
  return e instanceof Error
    ? e.message
    : typeof e === "object" && e !== null && "message" in e
      ? String((e as { message: unknown }).message)
      : String(e);
}

export function pickErrorMessage(p: BleProtocolBase<any>, e: unknown): string {
  const name = errName(e);
  const msg = errMessage(e);
  if (/user gesture/i.test(msg)) return MSG_NEEDS_CLICK;
  if (/permissions? policy|disallowed/i.test(msg)) return MSG_POLICY;
  if (/adapter|bluetooth (is )?(turned )?off|radio/i.test(msg)) return MSG_NO_ADAPTER;
  if (name === "NotFoundError") return msgNotChosen(p);
  if (name === "NotAllowedError" || name === "SecurityError") return MSG_PERMISSION_DENIED;
  return `Couldn't open the Bluetooth picker: ${msg}`;
}

function navigatorBluetooth(): Bluetooth | undefined {
  const nav = globalThis.navigator as (Navigator & { bluetooth?: Bluetooth }) | undefined;
  return nav?.bluetooth;
}
function defaultStorage(): StorageLike | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}
function readStored(storage: StorageLike | undefined, key: string): string | undefined {
  try {
    return storage?.getItem(key) || undefined;
  } catch {
    return undefined;
  }
}
function writeStored(storage: StorageLike | undefined, id: string | undefined, key: string): void {
  try {
    if (id) storage?.setItem(key, id);
    else storage?.removeItem(key);
  } catch {
    // not remembered: the next visit asks again
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, timers: Timers, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let done = false;
    const timer = timers.setTimeout(() => {
      if (done) return;
      done = true;
      reject(new Error(`${what}: no answer within ${ms / 1000} s`));
    }, ms);
    p.then(
      (v) => {
        if (done) return;
        done = true;
        timers.clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        if (done) return;
        done = true;
        timers.clearTimeout(timer);
        reject(e);
      },
    );
  });
}

/** writes bytes with response when asked (or when that is all the characteristic does), else without */
export function writeTo(ch: BluetoothRemoteGATTCharacteristic, bytes: Uint8Array<ArrayBuffer>, response?: boolean): Promise<void> {
  const withoutOk = ch.properties.writeWithoutResponse && typeof ch.writeValueWithoutResponse === "function";
  const withFn = typeof ch.writeValueWithResponse === "function" ? ch.writeValueWithResponse.bind(ch) : ch.writeValue?.bind(ch);
  const withOk = ch.properties.write && withFn !== undefined;
  if (withoutOk && (!response || !withOk)) return ch.writeValueWithoutResponse!(bytes);
  if (withFn) return withFn(bytes);
  if (withoutOk) return ch.writeValueWithoutResponse!(bytes);
  return Promise.reject(new Error("This characteristic can't be written."));
}

/** a toy the browser granted earlier: the remembered one, else (byName) the first free one with a matching name */
export function pickKnownDevice<D extends { id: string; name?: string | null }>(
  p: BleProtocolBase<any>,
  devices: D[],
  rememberedId: string | undefined,
  opts: { free?: (id: string) => boolean; byName?: boolean } = {},
): D | undefined {
  const free = opts.free ?? (() => true);
  if (rememberedId) {
    const hit = devices.find((d) => d.id === rememberedId);
    if (hit && free(hit.id)) return hit;
  }
  if (opts.byName === false) return undefined;
  return devices.find((d) => free(d.id) && matchesName(p, d.name));
}

const isWritable = (c: BluetoothRemoteGATTCharacteristic) => c.properties.write || c.properties.writeWithoutResponse;

/** the TX characteristic: the first of p.tx found in one of p.services, else the first writable one there */
export async function findTx(
  p: BleProtocolBase<any>,
  services: readonly BluetoothRemoteGATTService[],
): Promise<{ service: BluetoothRemoteGATTService; tx: BluetoothRemoteGATTCharacteristic; chars: BluetoothRemoteGATTCharacteristic[] } | undefined> {
  const wantServices = p.services.map((s) => s.toLowerCase());
  const wantTx = (p.tx ?? []).map((t) => t.toLowerCase());
  const ordered = [...services]
    .filter((s) => wantServices.includes(s.uuid.toLowerCase()))
    .sort((a, b) => wantServices.indexOf(a.uuid.toLowerCase()) - wantServices.indexOf(b.uuid.toLowerCase()));
  for (const service of ordered) {
    let chars: BluetoothRemoteGATTCharacteristic[];
    try {
      chars = await service.getCharacteristics();
    } catch {
      continue;
    }
    const tx = wantTx.length ? chars.find((c) => wantTx.includes(c.uuid.toLowerCase()) && isWritable(c)) : chars.find(isWritable);
    if (tx) return { service, tx, chars };
  }
  return undefined;
}

class Failure extends Error {
  readonly retry: boolean;
  constructor(message: string, retry = false) {
    super(message);
    this.retry = retry;
  }
}

type StartMode = "pick" | "silent" | "reconnect";

export function createBleLink<V extends Variant>(opts: BleLinkOptions<V>): BleLink<V> {
  const proto = opts.protocol;
  const timers = opts.timers ?? GLOBAL_TIMERS;
  const storage = opts.storage === null ? undefined : (opts.storage ?? defaultStorage());
  const storageKey = opts.storageKey ?? deviceKey(proto);
  const claims: InstanceClaims = opts.claims ?? NO_CLAIMS;
  const nameFallback = opts.nameFallback ?? true;
  const delays = opts.reconnectDelaysMs?.length ? opts.reconnectDelaysMs : DEFAULT_RECONNECT_DELAYS_MS;
  const batteryPollMs = opts.batteryPollMs ?? DEFAULT_BATTERY_POLL_MS;
  const writeTimeoutMs = opts.writeTimeoutMs ?? WRITE_TIMEOUT_MS;
  const statuses = createListeners<LinkStatus>();
  const ups = createListeners<void>();

  type BaseStatus = Pick<LinkStatus, "connection" | "device" | "message">;
  let st: BaseStatus = { connection: "disconnected" };
  let battery: number | undefined;
  let wanted = false;
  let device: BluetoothDevice | undefined;
  let tx: BluetoothRemoteGATTCharacteristic | undefined;
  let batteryChar: BluetoothRemoteGATTCharacteristic | undefined;
  let variant: V = proto.variant(undefined);
  let mustPick = false;
  let pending: Promise<void> | undefined;
  let generation = 0;
  let retryTimer: unknown;
  let batteryTimer: unknown;
  let attempt = 0;
  let everConnected = false;
  let writeFails = 0;
  let lastEmitted = "";
  let claimed: string | undefined;
  /** the command service's other characteristics (init writes), by uuid */
  const others = new Map<string, BluetoothRemoteGATTCharacteristic>();

  const free = (id: string) => claims.heldByOther(id) === undefined;
  function releaseClaim(): void {
    if (claimed !== undefined) claims.release(claimed);
    claimed = undefined;
  }

  let chain: Promise<void> = Promise.resolve();

  function enqueue(writes: readonly BleWrite[]): Promise<void> {
    const ch = tx;
    if (!ch) return Promise.reject(new Error("not connected"));
    const v = variant;
    const p = chain.then(async () => {
      for (const w of writes) {
        if (ch !== tx) throw new Error("the link changed");
        const target = w.char ? others.get(w.char.toLowerCase()) : ch;
        if (!target) throw new Error(`The toy has no characteristic ${w.char}`);
        await withTimeout(writeTo(target, w.bytes, v.response), writeTimeoutMs, timers, "Writing to the toy");
      }
    });
    chain = p.catch(() => undefined);
    return p.then(
      () => {
        writeFails = 0;
      },
      (e: unknown) => {
        if (ch === tx && st.connection === "connected") {
          writeFails++;
          if (writeFails >= WRITE_FAILS_RELINK) relink(`Writing to the toy failed: ${errMessage(e)}`);
        }
        throw e;
      },
    );
  }

  function deviceName(): string | undefined {
    return device?.name || undefined;
  }
  function status(): LinkStatus {
    const out: LinkStatus = { ...st };
    if (st.connection === "connected" && battery !== undefined) out.battery = battery;
    return out;
  }
  function emit(): void {
    const s = status();
    const key = JSON.stringify(s);
    if (key === lastEmitted) return;
    lastEmitted = key;
    statuses.emit(s);
  }
  function setStatus(next: BaseStatus): void {
    st = next;
    emit();
  }
  function named(extra: Omit<BaseStatus, "device">): BaseStatus {
    const name = deviceName();
    return name ? { ...extra, device: name } : extra;
  }
  function fail(message: string): void {
    setStatus(named({ connection: "error", message }));
  }

  const onGattDisconnected = (): void => {
    detach();
    if (!wanted) {
      if (st.connection === "connected" || st.connection === "connecting") setStatus(named({ connection: "disconnected" }));
      return;
    }
    scheduleReconnect();
  };

  function detach(): void {
    if (batteryTimer !== undefined) timers.clearTimeout(batteryTimer);
    batteryTimer = undefined;
    tx = undefined;
    batteryChar = undefined;
    others.clear();
    writeFails = 0;
  }

  function closeGatt(d: BluetoothDevice | undefined): void {
    if (d && !free(d.id)) return;
    try {
      if (d?.gatt?.connected) d.gatt.disconnect();
    } catch {
      // already gone
    }
  }

  function relink(reason: string): void {
    detach();
    const d = device;
    d?.removeEventListener("gattserverdisconnected", onGattDisconnected);
    closeGatt(d);
    d?.addEventListener("gattserverdisconnected", onGattDisconnected);
    if (!wanted) {
      fail(reason);
      return;
    }
    scheduleReconnect(reason);
  }

  function scheduleReconnect(reason?: string): void {
    if (retryTimer !== undefined) return;
    const delay = delays[Math.min(attempt, delays.length - 1)]!;
    attempt++;
    const name = deviceName();
    const secs = Math.round(delay / 1000) || 1;
    setStatus(
      named({
        connection: "connecting",
        message: !everConnected
          ? `Waiting for ${name ? `“${name}”` : "the toy"}: turn it on and keep it close. Trying again in ${secs} s…`
          : attempt === 1
            ? `${reason ? `${reason}. ` : "The toy disconnected. "}Reconnecting…`
            : `The toy is still away. Reconnect attempt ${attempt} in ${secs} s…`,
      }),
    );
    retryTimer = timers.setTimeout(() => {
      retryTimer = undefined;
      if (!wanted) return;
      void start(++generation, "reconnect");
    }, delay);
  }

  async function readBattery(): Promise<void> {
    const ch = batteryChar;
    if (!ch) return;
    try {
      const dv = await withTimeout(ch.readValue(), writeTimeoutMs, timers, "Reading the battery");
      if (dv.byteLength > 0) {
        const pct = dv.getUint8(0);
        if (pct <= 100) battery = pct;
        emit();
      }
    } catch {
      // the battery is a nice-to-have
    }
  }

  function scheduleBattery(): void {
    if (!batteryChar) return;
    batteryTimer = timers.setTimeout(() => {
      batteryTimer = undefined;
      if (st.connection !== "connected") return;
      void readBattery();
      scheduleBattery();
    }, batteryPollMs);
  }

  async function chooseDevice(bt: Bluetooth, mode: StartMode, gen: number): Promise<BluetoothDevice | undefined> {
    if (device && !mustPick && free(device.id)) return device;
    if (!mustPick && typeof bt.getDevices === "function") {
      try {
        const known = pickKnownDevice(proto, await bt.getDevices(), readStored(storage, storageKey), { free, byName: nameFallback });
        if (known) return known;
      } catch {
        // fall through to the picker
      }
      if (gen !== generation) return undefined;
    }
    if (mode === "silent") return undefined;
    let d: BluetoothDevice;
    try {
      d = await bt.requestDevice(requestOptions(proto));
    } catch (e) {
      throw new Failure(pickErrorMessage(proto, e));
    }
    mustPick = false;
    const other = claims.heldByOther(d.id);
    if (other !== undefined) throw new Failure(alreadyConnectedMessage(other));
    return d;
  }

  async function open(dev: BluetoothDevice, gen: number): Promise<boolean> {
    const name = dev.name || undefined;
    const gatt = dev.gatt;
    if (!gatt) throw new Failure(`This Bluetooth device has no GATT server, so it can't be a ${proto.label} toy.`);
    let server;
    try {
      server = await gatt.connect();
    } catch (e) {
      throw new Failure(`Couldn't connect to ${name ? `“${name}”` : "the toy"}: ${errMessage(e)}. Is it on and in range?`, true);
    }
    if (gen !== generation) return false;
    let services: BluetoothRemoteGATTService[];
    try {
      services = await server.getPrimaryServices();
    } catch (e) {
      const n = errName(e);
      if (n === "SecurityError") {
        mustPick = true;
        writeStored(storage, undefined, storageKey);
        throw new Failure(MSG_PICK_AGAIN);
      }
      if (n === "NotFoundError") throw new Failure(msgNoService(proto));
      throw new Failure(`Couldn't read the toy's services: ${errMessage(e)}`, true);
    }
    if (gen !== generation) return false;
    const found = await findTx(proto, services);
    if (gen !== generation) return false;
    if (!found) throw new Failure(msgNoService(proto));
    for (const c of found.chars) others.set(c.uuid.toLowerCase(), c);
    const bat = services.find((s) => s.uuid.toLowerCase() === BATTERY_SERVICE);
    if (bat) {
      try {
        batteryChar = await bat.getCharacteristic(BATTERY_LEVEL);
      } catch {
        batteryChar = undefined;
      }
    }
    if (gen !== generation) return false;
    tx = found.tx;
    return true;
  }

  async function start(gen: number, mode: StartMode): Promise<void> {
    try {
      const bt = opts.bluetooth ?? navigatorBluetooth();
      if (!bluetoothAvailable(bt)) {
        if (mode === "silent") {
          wanted = false;
          return;
        }
        const secure = opts.secureContext ?? (globalThis as { isSecureContext?: boolean }).isSecureContext;
        throw new Failure(secure === false ? MSG_INSECURE : MSG_NO_BLUETOOTH);
      }
      if (mode === "pick") setStatus({ connection: "connecting", message: "Looking for the toy…" });
      const dev = await chooseDevice(bt!, mode, gen);
      if (gen !== generation) return;
      if (!dev) {
        wanted = false;
        return;
      }
      if (!claims.claim(dev.id)) {
        const other = claims.heldByOther(dev.id);
        throw new Failure(alreadyConnectedMessage(other ?? "another device"));
      }
      if (claimed !== dev.id) releaseClaim();
      claimed = dev.id;
      if (dev !== device) {
        device?.removeEventListener("gattserverdisconnected", onGattDisconnected);
        device = dev;
        battery = undefined;
        dev.addEventListener("gattserverdisconnected", onGattDisconnected);
      }
      variant = proto.variant(dev.name || undefined);
      writeStored(storage, dev.id, storageKey);
      if (mode !== "reconnect") setStatus(named({ connection: "connecting", message: "Connecting to the toy…" }));
      const ok = await open(dev, gen);
      if (!ok || gen !== generation) return;
      const init = proto.init?.(variant) ?? [];
      if (init.length) {
        try {
          await enqueue(init);
        } catch (e) {
          throw new Failure(`The toy didn't take its start command: ${errMessage(e)}`, true);
        }
        if (gen !== generation) return;
      }
      attempt = 0;
      everConnected = true;
      writeFails = 0;
      setStatus(named({ connection: "connected" }));
      ups.emit();
      void readBattery();
      scheduleBattery();
    } catch (e) {
      if (gen !== generation) return;
      const failure = e instanceof Failure ? e : new Failure(`The toy failed: ${errMessage(e)}`, true);
      detach();
      if (failure.retry && wanted && device && mode !== "silent") {
        scheduleReconnect();
        return;
      }
      wanted = false;
      closeGatt(device);
      releaseClaim();
      if (mode === "silent") {
        const message = failure.retry
          ? `${deviceName() ? `“${deviceName()}”` : "The toy"} isn't reachable. Turn it on and click Connect.`
          : failure.message;
        setStatus(named({ connection: "disconnected", message }));
        return;
      }
      fail(failure.message);
    }
  }

  function begin(mode: "pick" | "silent"): Promise<void> {
    if (st.connection === "connected" && tx) return Promise.resolve();
    if (pending) return pending;
    if (mode === "silent" && wanted) return Promise.resolve();
    wanted = true;
    everConnected = false;
    if (retryTimer !== undefined) {
      timers.clearTimeout(retryTimer);
      retryTimer = undefined;
    }
    const gen = ++generation;
    pending = start(gen, mode)
      .catch((e: unknown) => {
        if (gen === generation) fail(`The toy failed: ${errMessage(e)}`);
      })
      .finally(() => {
        if (gen === generation) pending = undefined;
      });
    return pending;
  }

  return {
    connect: () => begin("pick"),
    resume: () => begin("silent"),
    async disconnect(last) {
      wanted = false;
      const gen = ++generation;
      pending = undefined;
      attempt = 0;
      if (retryTimer !== undefined) timers.clearTimeout(retryTimer);
      retryTimer = undefined;
      const d = device;
      const was = st.connection;
      const final = tx && last ? enqueue(last(variant)).catch(() => undefined) : Promise.resolve();
      // keep TX until the final writes are out
      const keep = tx;
      detach();
      tx = keep;
      if (was !== "disconnected") setStatus(named({ connection: "disconnected" }));
      try {
        await withTimeout(final, STOP_WRITE_TIMEOUT_MS, timers, "Stopping the toy");
      } catch {
        // best effort
      }
      if (gen !== generation) return;
      tx = undefined;
      d?.removeEventListener("gattserverdisconnected", onGattDisconnected);
      closeGatt(d);
      d?.addEventListener("gattserverdisconnected", onGattDisconnected);
      releaseClaim();
    },
    enqueue,
    writeNow(writes) {
      const ch = tx;
      if (!ch) return;
      try {
        for (const w of writes) if (!w.char) writeTo(ch, w.bytes, variant.response).catch(() => undefined);
      } catch {
        // page is going away anyway
      }
    },
    ready: () => st.connection === "connected" && tx !== undefined,
    variant: () => variant,
    status,
    onStatus: (cb) => statuses.add(cb),
    onUp: (cb) => ups.add(cb),
    deviceId: () => device?.id ?? readStored(storage, storageKey),
    forget() {
      writeStored(storage, undefined, storageKey);
    },
    release: releaseClaim,
  };
}
