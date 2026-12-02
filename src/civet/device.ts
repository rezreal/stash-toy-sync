// The DG-Lab Civet edging sensor over Web Bluetooth as a Toy Sync input
// device (kind "civet"): it reports a pressure every 100 ms and outputs
// nothing. Wire format: ./protocol.ts.
//
// - Connect picks the sensor in the browser's Bluetooth list, subscribes to
//   its notifications and starts the pressure reports. Every reading goes to
//   onReading() (and from the manager to the "toysync:sensor" event); the
//   status carries the pressure rounded to 0.1 kPa, a few times per second,
//   for the pages and "toysync:status".
// - Zero makes the current pressure the new 0; Flip display turns the
//   sensor's screen around (the device doesn't say which way it is, so the
//   driver alternates between the two orientations).
// - When the reports stop coming while the link is up, the reading is shown
//   as unknown and the start command is sent again.
// - A dropped link is retried by the DeviceManager through resume(), which
//   only ever reconnects the sensor this instance was connected to (the
//   first instance "toysync.civet.device", others "….<instanceId>") and
//   never one another instance holds (ctx.claims).
// - Disconnect stops the reports first (best effort), then closes the link.
// - drive(), nudge(), test() and stopNow() do nothing: there is no output.
import { MSG_NO_BLUETOOTH, MSG_WAITING_TURN, bytesOf, errMessage, errName, withTimeout, writeBytes } from "../coyote/link.ts";
import { alreadyConnectedMessage, instanceClaims, type InstanceClaims } from "../devices/claims.ts";
import type { StorageLike } from "../devices/calibration.ts";
import { instanceInfoOf, instanceStorageKey } from "../devices/instances.ts";
import type { DriverContext } from "../devices/registry.ts";
import type { DeviceAction, DeviceStatus, MappingTarget, SensorDevice, SensorReading } from "../devices/types.ts";
import type { Bluetooth, BluetoothDevice, BluetoothRemoteGATTCharacteristic, BluetoothRemoteGATTServer } from "../lovense/bluetooth.d.ts";
import { createListeners, defaultNow, GLOBAL_TIMERS, type Timers } from "../util/timers.ts";
import {
  CIVET_BATTERY,
  CIVET_BATTERY_SERVICE,
  CIVET_NAME_PREFIX,
  CIVET_NOTIFY,
  CIVET_SERVICE,
  CIVET_WRITE,
  COLOUR_COUNT,
  colourValue,
  INDICATOR_YELLOW,
  orientationCommand,
  parseBattery,
  parsePressure,
  reportCommand,
  zeroCommand,
  type Orientation,
} from "./protocol.ts";

export const CIVET_LABEL = "Civet";
/** id of the sensor this instance was last connected to */
export const DEVICE_KEY = "toysync.civet.device";
/** localStorage: the indicator colour value chosen for this sensor (per instance) */
export const COLOUR_KEY = "toysync.civet.colour";
/** the status carries a new pressure at most this often */
export const STATUS_MIN_MS = 250;
/** no report for this long while connected: the reading is unknown and the start command is sent again */
export const STALE_MS = 3000;
/** how much of the past history() keeps */
export const HISTORY_MS = 60_000;
/** how long gatt.connect() may take before the attempt is given up */
export const CONNECT_TIMEOUT_MS = 20_000;
/** how long finding the service and starting the reports may take */
export const OPEN_TIMEOUT_MS = 15_000;
/** how long the stop command gets before the link is closed anyway */
export const STOP_TIMEOUT_MS = 500;
/** a picker request pending this long can be replaced by a new Connect click */
export const PICKER_STALE_MS = 3000;

export const MSG_NOT_CHOSEN =
  "No Civet chosen. Turn it on, close the DG-LAB app (a sensor connected to the app is invisible to the browser) and pick " +
  "“47L124000” in the browser's Bluetooth list. If it isn't listed, press its power button five times in a row: the " +
  "Bluetooth icon on its display turns yellow when it can be found.";
export const MSG_IN_USE = "The Civet is already connected in this page by another plugin.";
export const MSG_GONE = "The Civet disconnected. Reconnecting when it is back…";
export const MSG_WRONG_DEVICE = "This device has no Civet sensor service. Pick “47L124000” in the Bluetooth list.";
export const MSG_PICK_AGAIN = "The browser hasn't granted the Civet's services to the site yet. Click Connect and pick it again.";
export const MSG_NO_ANSWER = "The Civet didn't answer. Is it on, in range and not connected to the DG-LAB app?";

export interface CivetDevice extends SensorDevice {
  readonly kind: "civet";
  /** makes the current pressure the new zero */
  zero(): void;
  /** turns the sensor's display around */
  flipDisplay(): void;
  /** the indicator colour value in use, 1..COLOUR_COUNT */
  colour(): number;
  /** the next indicator colour value (after the last, the first again); remembered per sensor instance */
  nextColour(): void;
  /** the readings of the last HISTORY_MS, oldest first */
  history(): readonly SensorReading[];
  resume(): Promise<void>;
  actions(): readonly DeviceAction[];
  mappingTargets(): readonly MappingTarget[];
  forget(): void;
  dispose(): void;
}

export interface CivetDeviceOptions {
  /** default navigator.bluetooth */
  bluetooth?: Bluetooth | undefined;
  /** default localStorage, null = don't remember */
  storage?: StorageLike | null;
  /** which sensors other instances hold; default ctx.claims for the context's instance */
  claims?: InstanceClaims;
  /** default the context's, else the global ones */
  timers?: Timers;
  now?: () => number;
  log?: Pick<Console, "warn" | "info">;
  /** a React component (props { device }): the pressure trace */
  settingsPanel?: unknown;
  connectTimeoutMs?: number;
  openTimeoutMs?: number;
}

type Connection = DeviceStatus["connection"];

/** an attempt that was replaced or cancelled: nothing to report */
const SUPERSEDED = Symbol("superseded");

class Failure extends Error {
  /** the grant is stale: forget the device so the next Connect shows the picker */
  readonly repick: boolean;
  constructor(message: string, repick = false) {
    super(message);
    this.repick = repick;
  }
}

function navigatorBluetooth(): Bluetooth | undefined {
  const nav = globalThis.navigator as (Navigator & { bluetooth?: Bluetooth }) | undefined;
  return nav?.bluetooth;
}

function defaultStorage(): StorageLike | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** status message for a failed requestDevice() */
export function pickErrorMessage(e: unknown): string {
  const name = errName(e);
  const msg = errMessage(e);
  if (/user gesture/i.test(msg)) return "Click Connect to choose the Civet: the browser shows its Bluetooth picker only after a click.";
  if (name === "NotFoundError") return MSG_NOT_CHOSEN;
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "The browser blocked Bluetooth for this site. Allow it in the site settings (the icon left of the address bar) and try again.";
  }
  return `Couldn't open the Bluetooth picker: ${msg}`;
}

/** a pressure for the status: 0.1 kPa steps, never -0 */
export function roundPressure(kpa: number): number {
  return Math.round(kpa * 10) / 10 + 0;
}

export function createCivetDevice(ctx: DriverContext | undefined, opts: CivetDeviceOptions = {}): CivetDevice {
  const bt = "bluetooth" in opts ? opts.bluetooth : navigatorBluetooth();
  const storage = opts.storage === undefined ? defaultStorage() : opts.storage;
  const inst = instanceInfoOf(ctx, "civet");
  const first = inst.ordinal <= 1;
  const deviceKey = instanceStorageKey(DEVICE_KEY, inst);
  const colourKey = instanceStorageKey(COLOUR_KEY, inst);
  const claims = opts.claims ?? instanceClaims(ctx?.claims, inst.id);
  const timers = opts.timers ?? ctx?.timers ?? GLOBAL_TIMERS;
  const now = opts.now ?? ctx?.now ?? defaultNow;
  const log = opts.log ?? console;
  const connectTimeoutMs = opts.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
  const openTimeoutMs = opts.openTimeoutMs ?? OPEN_TIMEOUT_MS;

  let connection: Connection = "disconnected";
  let error: string | null = null;
  let notice: string | null = null;
  /** the link dropped and nobody disconnected since: quiet reconnects keep saying so */
  let lost = false;
  /** the sensor whose link is up */
  let dev: BluetoothDevice | null = null;
  /** the sensor a link is being set up to */
  let opening: BluetoothDevice | null = null;
  let tx: BluetoothRemoteGATTCharacteristic | null = null;
  let rx: BluetoothRemoteGATTCharacteristic | null = null;
  let batteryCh: BluetoothRemoteGATTCharacteristic | null = null;
  let battery: number | undefined;
  let orientation: Orientation = 1;
  /** the indicator colour value sent with the report command */
  let colour = INDICATOR_YELLOW;
  /** bumped whenever the current attempt or link ends: late answers of an older one are dropped */
  let generation = 0;
  let pending: Promise<void> | undefined;
  /** when the pending attempt opened the picker; undefined once a device was chosen */
  let pickingSince: number | undefined;
  /** the last link being closed (stop command, then the GATT disconnect) */
  let closing: Promise<void> | undefined;
  /** GATT operations run one at a time */
  let chain: Promise<unknown> = Promise.resolve();

  let last: SensorReading | undefined;
  let past: SensorReading[] = [];
  /** the pressure in the status */
  let shown: number | null = null;
  let shownAt = -Infinity;
  /** pending: the status follows the last reading once STATUS_MIN_MS are over */
  let showTimer: unknown;
  let staleTimer: unknown;

  const statusListeners = new Set<(s: DeviceStatus) => void>();
  const readingListeners = createListeners<SensorReading>();
  let lastStatus = "";

  function read(key: string): string | null {
    try {
      return storage?.getItem(key) || null;
    } catch {
      return null;
    }
  }

  colour = colourValue(Number(read(colourKey)));

  function remember(id: string | null): void {
    try {
      if (id) storage?.setItem(deviceKey, id);
      else storage?.removeItem?.(deviceKey);
    } catch {
      // not remembered: no reconnect on the next visit
    }
  }

  function status(): DeviceStatus {
    const out: DeviceStatus = { connection };
    const name = (dev ?? opening)?.name;
    if (name) out.device = name;
    const message = error ?? (!bt ? MSG_NO_BLUETOOTH : null) ?? notice;
    if (message) out.message = message;
    if (connection === "connected") {
      if (battery !== undefined) out.battery = battery;
      out.sensor = { pressure: shown };
    }
    return out;
  }

  function emit(): void {
    const st = status();
    const json = JSON.stringify(st);
    if (json === lastStatus) return;
    lastStatus = json;
    for (const cb of [...statusListeners]) {
      try {
        cb(st);
      } catch (e) {
        log.warn("[toysync] civet status listener failed", e);
      }
    }
  }

  function setConnection(c: Connection, err: string | null, note: string | null = null): void {
    connection = c;
    error = err;
    notice = note;
    emit();
  }

  /** one GATT operation after the ones before it, each given `ms` */
  function gatt<T>(op: () => Promise<T>, ms = openTimeoutMs): Promise<T> {
    const run = chain.then(() => withTimeout(op(), ms, timers, "The Civet"));
    chain = run.catch(() => undefined);
    return run;
  }

  /* ---------- readings ---------- */

  function clearStale(): void {
    if (staleTimer !== undefined) timers.clearTimeout(staleTimer);
    staleTimer = undefined;
  }

  function clearShow(): void {
    if (showTimer !== undefined) timers.clearTimeout(showTimer);
    showTimer = undefined;
  }

  /** the status takes the last reading's pressure */
  function show(): void {
    clearShow();
    if (!last || connection !== "connected") return;
    const rounded = roundPressure(last.pressure);
    if (rounded === shown) return;
    shown = rounded;
    shownAt = now();
    emit();
  }

  /** the reports stopped: say so, and ask for them again */
  function onStale(): void {
    staleTimer = undefined;
    const c = tx;
    if (!c || connection !== "connected") return;
    last = undefined;
    shown = null;
    clearShow();
    emit();
    gatt(() => writeBytes(c, reportCommand(true, colour))).catch((e: unknown) => log.warn("[toysync] civet: asking for reports again failed", e));
    staleTimer = timers.setTimeout(onStale, STALE_MS);
  }

  function watchReports(): void {
    clearStale();
    staleTimer = timers.setTimeout(onStale, STALE_MS);
  }

  function onNotify(): void {
    const pressure = parsePressure(bytesOf(rx?.value));
    if (pressure === undefined || connection !== "connected") return;
    const t = now();
    const reading: SensorReading = { pressure, at: t };
    last = reading;
    past.push(reading);
    while (past.length > 0 && t - past[0]!.at > HISTORY_MS) past.shift();
    watchReports();
    if (roundPressure(pressure) !== shown) {
      // at once when the last change is long enough ago, else as soon as it is (the latest always shows)
      const wait = shown === null ? 0 : shownAt + STATUS_MIN_MS - t;
      if (wait <= 0) show();
      else if (showTimer === undefined) showTimer = timers.setTimeout(show, wait);
    }
    readingListeners.emit(reading);
  }

  function onBattery(): void {
    const v = parseBattery(bytesOf(batteryCh?.value));
    if (v === undefined) return;
    battery = v;
    emit();
  }

  /** the battery level, read once and then followed; a sensor without it still works */
  async function followBattery(device: BluetoothDevice, gen: number): Promise<void> {
    try {
      const service = await gatt(() => device.gatt!.getPrimaryService(CIVET_BATTERY_SERVICE));
      const ch = await gatt(() => service.getCharacteristic(CIVET_BATTERY));
      if (gen !== generation) return;
      batteryCh = ch;
      ch.addEventListener("characteristicvaluechanged", onBattery);
      try {
        const v = parseBattery(bytesOf(await gatt(() => ch.readValue())));
        if (gen === generation && v !== undefined) {
          battery = v;
          emit();
        }
      } catch {
        // notifications may still say
      }
      if (gen === generation && ch.properties.notify) await gatt(() => ch.startNotifications());
    } catch (e) {
      log.info("[toysync] civet: no battery level", e);
    }
  }

  /* ---------- link ---------- */

  const onGone = (): void => {
    if (!dev) return;
    teardown();
    lost = true;
    setConnection("error", MSG_GONE);
  };

  /** forgets the link (not closing it): listeners, characteristics, readings, the claim */
  function teardown(): void {
    generation++;
    clearStale();
    clearShow();
    const d = dev ?? opening;
    if (d) {
      d.removeEventListener("gattserverdisconnected", onGone);
      claims.release(d.id);
    }
    rx?.removeEventListener("characteristicvaluechanged", onNotify);
    batteryCh?.removeEventListener("characteristicvaluechanged", onBattery);
    dev = null;
    opening = null;
    tx = null;
    rx = null;
    batteryCh = null;
    battery = undefined;
    last = undefined;
    past = [];
    shown = null;
    shownAt = -Infinity;
    chain = Promise.resolve();
  }

  function closeGatt(d: BluetoothDevice | null): void {
    try {
      if (d?.gatt) d.gatt.disconnect(); // also abandons a connect that is still pending
    } catch {
      // already gone
    }
  }

  /** finds the characteristics, subscribes and starts the reports */
  async function setUp(device: BluetoothDevice, gen: number): Promise<void> {
    const alive = () => {
      if (gen !== generation) throw SUPERSEDED;
    };
    let server: BluetoothRemoteGATTServer;
    try {
      server = await withTimeout(device.gatt!.connect(), connectTimeoutMs, timers, "Connecting");
    } catch (e) {
      alive();
      throw new Failure(/no answer within/.test(errMessage(e)) ? MSG_NO_ANSWER : `Couldn't connect to the Civet: ${errMessage(e)}. Is it on and in range?`);
    }
    alive();
    let write: BluetoothRemoteGATTCharacteristic, notify: BluetoothRemoteGATTCharacteristic;
    try {
      const service = await gatt(() => server.getPrimaryService(CIVET_SERVICE));
      write = await gatt(() => service.getCharacteristic(CIVET_WRITE));
      notify = await gatt(() => service.getCharacteristic(CIVET_NOTIFY));
    } catch (e) {
      alive();
      if (errName(e) === "SecurityError") throw new Failure(MSG_PICK_AGAIN, true);
      if (errName(e) === "NotFoundError") throw new Failure(MSG_WRONG_DEVICE, true);
      throw new Failure(`Couldn't set up the Civet: ${errMessage(e)}`);
    }
    alive();
    tx = write;
    rx = notify;
    notify.addEventListener("characteristicvaluechanged", onNotify);
    try {
      await gatt(() => notify.startNotifications());
      alive();
      await gatt(() => writeBytes(write, reportCommand(true, colour)));
    } catch (e) {
      alive();
      throw new Failure(`Couldn't start the Civet's pressure reports: ${errMessage(e)}`);
    }
    alive();
  }

  /** connects `device`; quiet = a reconnect nobody clicked for (failures aren't errors) */
  async function open(device: BluetoothDevice, quiet: boolean): Promise<void> {
    const other = claims.heldByOther(device.id);
    if (other !== undefined) {
      if (!quiet) setConnection("error", alreadyConnectedMessage(other));
      return;
    }
    if (device.gatt?.connected) {
      // connected in this page, and not by us: another plugin is using it
      if (!quiet) setConnection("error", MSG_IN_USE);
      return;
    }
    if (!device.gatt) {
      if (!quiet) setConnection("error", MSG_WRONG_DEVICE);
      return;
    }
    const gen = ++generation;
    opening = device;
    claims.claim(device.id);
    setConnection("connecting", null, quiet && lost ? MSG_GONE : null);
    try {
      // one link is set up at a time across the page's devices (ClaimRegistry.exclusive)
      await claims.exclusive(
        () => {
          if (gen !== generation) throw SUPERSEDED;
          return setUp(device, gen);
        },
        () => {
          if (gen === generation) setConnection("connecting", null, MSG_WAITING_TURN);
        },
      );
    } catch (e) {
      if (e === SUPERSEDED || gen !== generation) {
        // disconnect() or a newer attempt cleaned up; a link that still came up for nobody is closed
        if (dev !== device && opening !== device) closeGatt(device);
        return;
      }
      const failure = e instanceof Failure ? e : new Failure(`The Civet failed: ${errMessage(e)}`);
      teardown();
      closeGatt(device);
      if (failure.repick) remember(null);
      if (quiet && !failure.repick) {
        log.info("[toysync] civet not reachable, not reconnecting now", e);
        setConnection("disconnected", null, lost ? MSG_GONE : null);
      } else {
        setConnection("error", failure.message);
      }
      return;
    }
    if (gen !== generation) return;
    lost = false;
    opening = null;
    dev = device;
    device.addEventListener("gattserverdisconnected", onGone);
    remember(device.id);
    setConnection("connected", null);
    watchReports();
    void followBattery(device, gen);
  }

  async function pick(): Promise<void> {
    if (!bt) {
      setConnection("error", MSG_NO_BLUETOOTH);
      return;
    }
    if (closing) await closing;
    const gen = ++generation;
    lost = false;
    pickingSince = now();
    let picked: BluetoothDevice;
    try {
      picked = await bt.requestDevice({
        filters: [{ namePrefix: CIVET_NAME_PREFIX }],
        optionalServices: [CIVET_SERVICE, CIVET_BATTERY_SERVICE],
      });
    } catch (e) {
      if (gen === generation) setConnection("error", pickErrorMessage(e));
      return;
    }
    if (gen !== generation) return; // a newer click or a disconnect took over
    pickingSince = undefined;
    await open(picked, false);
  }

  async function reconnect(): Promise<void> {
    if (closing) await closing;
    const known = read(deviceKey);
    if (!bt || !known || typeof bt.getDevices !== "function") return;
    const found = (await bt.getDevices()).find((d) => d.id === known);
    if (!found || connection === "connected" || connection === "connecting") return;
    await open(found, true);
  }

  /** runs one attempt at a time; a newer one may replace it (see connect()) */
  function begin(attempt: () => Promise<void>): Promise<void> {
    const run: Promise<void> = attempt()
      .catch((e: unknown) => log.warn("[toysync] civet connect failed", e))
      .finally(() => {
        if (pending === run) {
          pending = undefined;
          pickingSince = undefined;
        }
      });
    pending = run;
    return run;
  }

  function send(what: string, bytes: Uint8Array<ArrayBuffer>): void {
    const c = tx;
    if (!c || connection !== "connected") return;
    gatt(() => writeBytes(c, bytes)).catch((e: unknown) => log.warn(`[toysync] civet: ${what} failed`, e));
  }

  const device: CivetDevice = {
    kind: "civet",
    sensor: true,
    get id() {
      return dev?.id ?? read(deviceKey) ?? (first ? "civet" : inst.id);
    },
    connect() {
      if (connection === "connected") return Promise.resolve();
      if (pending) {
        // A fresh picker request stays the same attempt (a double-click must
        // not open two choosers); one that has been pending a while is taken
        // as lost (the chooser can end up behind a window) and asked again.
        const lostPicker = pickingSince !== undefined && now() - pickingSince >= PICKER_STALE_MS;
        if (!lostPicker) return pending;
      }
      return begin(pick);
    },
    resume() {
      if (pending) return pending;
      if (connection === "connected" || connection === "connecting") return Promise.resolve();
      return begin(reconnect);
    },
    disconnect() {
      const d = dev ?? opening;
      const c = dev ? tx : null;
      teardown(); // also drops whatever attempt is in flight
      lost = false;
      pending = undefined;
      pickingSince = undefined;
      setConnection("disconnected", null);
      if (!d) return;
      // the reports stop first (best effort), then the link closes
      const stop = c ? withTimeout(writeBytes(c, reportCommand(false, colour)), STOP_TIMEOUT_MS, timers, "Stopping the Civet").catch(() => undefined) : Promise.resolve();
      const done: Promise<void> = stop.then(() => {
        closeGatt(d);
        if (closing === done) closing = undefined;
      });
      closing = done;
    },
    status,
    onStatus(cb) {
      statusListeners.add(cb);
      return () => {
        statusListeners.delete(cb);
      };
    },
    reading: () => last,
    onReading: (cb) => readingListeners.add(cb),
    history: () => past,
    zero() {
      send("zeroing the pressure", zeroCommand());
    },
    flipDisplay() {
      if (!tx || connection !== "connected") return;
      orientation = orientation === 1 ? 3 : 1;
      send("turning the display", orientationCommand(orientation));
    },
    colour: () => colour,
    nextColour() {
      if (!tx || connection !== "connected") return;
      colour = (colour % COLOUR_COUNT) + 1;
      try {
        storage?.setItem(colourKey, String(colour));
      } catch {
        // not remembered: the first colour again on the next visit
      }
      // the colour travels with the report command: asking for the reports again sets it
      send("setting the indicator colour", reportCommand(true, colour));
      // the status itself didn't change, the action's label did: tell the listeners anyway
      lastStatus = "";
      emit();
    },
    drive() {
      // an input device: nothing to drive
    },
    nudge: () => false,
    test() {
      // nothing to test: the reading is live
    },
    stopNow() {
      // no output to stop; the readings go on
    },
    actions(): readonly DeviceAction[] {
      if (connection !== "connected") return [];
      return [
        { id: "zero", label: "Zero pressure", run: () => device.zero() },
        { id: "flip", label: "Flip display", run: () => device.flipDisplay() },
        { id: "colour", label: `Colour ${colour} of ${COLOUR_COUNT}: next`, run: () => device.nextColour() },
      ];
    },
    // nothing a script could drive
    mappingTargets: () => [],
    defaultMapping: () => ({}),
    settingsPanel: opts.settingsPanel,
    forget() {
      remember(null);
    },
    dispose() {
      const d = dev ?? opening;
      teardown();
      closeGatt(d);
      pending = undefined;
      statusListeners.clear();
      readingListeners.clear();
    },
  };
  return device;
}
