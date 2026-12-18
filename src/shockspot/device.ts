// The Shockspot thrusting machine as a self-timed ToyDevice (kind
// "shockspot"): a linear actuator on a USB RS-485 adapter, driven over Web
// Serial with Modbus RTU (modbus.ts, link.ts). Like the Bluetooth strokers it
// reads the script and the clock itself: every time the script passes a point
// the machine is sent the next one (blestroker/planner.ts), as a trapezoid
// move whose speed makes it arrive on time (motion.ts).
//
// - Mapping targets: "position" (by default the main script) and
//   "softness", an optional second channel. Without one, softness comes from
//   the scene (options.softness, the scene tab), else the device setting.
// - Connecting resets the alarm, hands control to Modbus, turns the servo on
//   and homes (the machine retracts fully, up to ~15 s): the controller's
//   "homed" flag can outlive a fault, so it is never trusted.
// - One loop (pump) owns the line once connected: a waiting move goes first,
//   then the status poll every POLL_MS. Moves replace each other while
//   waiting (only the newest one is sent).
// - Pause, the end, a closed scene, stopNow() and the edging hold brake the
//   machine where it is (deceleration stop). On a machine that lies flat
//   (setting liesFlat) a pause or the end then lets go: once it stands, the
//   servo goes off and the holding brake is released, so the rod gives way.
//   Play or a seek takes hold again (brake on, servo on, checked) before the
//   first move. Disconnect brakes, engages the holding brake, turns the servo
//   off and closes the port.
// - Easing in: after play, a seek, taking hold again or a reset the moves
//   start soft and slow and reach the set softness and top speed over
//   easeInS seconds (motion.ts).
// - Timers: worker-backed in the browser (util/bgtimers.ts), so a background
//   tab doesn't slow the moves or the status reads down.
// - Virtual: while the 3D preview is open and no machine is connected
//   (simulate(true)), playback and Test drive a simulated machine with the
//   same moves, softness, easing and pauses; position() reports it.
// - An alarm stops everything until Reset alarm (an action, also in the
//   navbar menu): reset, servo on, home again; playback goes on with the
//   next play or seek, not by itself.
// - Find entry point: home, then step forward; at each step the servo lets go
//   for a moment and the machine is read again. Where it springs back, it
//   touches: that is the entry point (coarse 5 mm steps, then 1 mm), stored
//   in the settings. The script then runs from there to the chosen depth.
// - Per instance: the remembered port (toysync.shockspot.port) and the
//   settings (toysync.shockspot.settings), the first instance under those
//   keys, others with ".<instance id>" appended.
import { instanceClaims, alreadyConnectedMessage, NO_CLAIMS, type InstanceClaims } from "../devices/claims.ts";
import { instanceStorageKey } from "../devices/instances.ts";
import type { StorageLike } from "../devices/calibration.ts";
import type { DriverContext } from "../devices/registry.ts";
import type {
  ChannelMapping,
  DeviceAction,
  DeviceProgram,
  DeviceStatus,
  MappingTarget,
  PlaybackEvent,
  ScriptChannel,
  SelfTimedDevice,
} from "../devices/types.ts";
import { findChannel, STROKE_CHANNEL } from "../mapping/channels.ts";
import { IDLE, nextMove, positionAt, type PlannerState, type Point } from "../blestroker/planner.ts";
import { applyChannelMap, clamp, num } from "../tcode/core.ts";
import { portClaimKey, portId } from "../tcode/engine.ts";
import type { SerialLike, SerialPortLike } from "../tcode/serial.d.ts";
import { deviceTimers } from "../util/bgtimers.ts";
import { createListeners } from "../util/timers.ts";
import { openModbusLink, type ModbusLink } from "./link.ts";
import {
  alarmText,
  COIL_ALARM_RESET,
  COIL_BRAKE_RELEASE,
  COIL_DECEL_STOP,
  COIL_HOME,
  COIL_MODBUS,
  COIL_SERVO,
  moveRequest,
  parseStatus,
  readHolding,
  REG_STATUS,
  STATUS_LEN,
  writeCoil,
  type Status,
} from "./modbus.ts";
import {
  DEFAULT_SETTINGS,
  easedLimits,
  easeFactor,
  HARD_STOP_MARGIN_MM,
  normalizeSettings,
  planMove,
  positionOf,
  readSoftness,
  reach,
  STROKE_SIZES,
  targetMm,
  trapezoidAt,
  trapezoidMs,
  type ShockspotSettings,
} from "./motion.ts";

export const SHOCKSPOT_KIND = "shockspot";
export const LABEL = "Shockspot";
export const POSITION_TARGET = "position";
export const SOFTNESS_TARGET = "softness";
export const SHOCKSPOT_TARGETS: readonly MappingTarget[] = Object.freeze([
  { id: POSITION_TARGET, label: "Position", group: "Linear" },
  { id: SOFTNESS_TARGET, label: "Softness", group: "Feel" },
]);
export const PORT_KEY = "toysync.shockspot.port";
export const SETTINGS_KEY = "toysync.shockspot.settings";

export const TICK_MS = 20;
export const POLL_MS = 80;
/** the fewest ms between two moves (one move write plus one status poll fit in between) */
export const MIN_MOVE_INTERVAL_MS = 50;
export const HOME_TIMEOUT_MS = 15_000;
export const TEST_STROKE_MS = 1200;
/** the entry point search */
export const PROBE = Object.freeze({
  coarseStepMm: 5,
  fineStepMm: 1,
  fineBackMm: 8,
  speed: 20,
  accelG: 0.1,
  releaseMs: 80,
  settleMs: 50,
  springbackMm: 0.3,
  returnSpeed: 10,
  moveTimeoutMs: 10_000,
});

export const MSG_INSECURE = "Web Serial needs a secure page. Open Stash via HTTPS or http://localhost to connect the machine.";
export const MSG_UNSUPPORTED = "This browser has no Web Serial support. Use Chrome or Edge on a desktop computer.";
export const MSG_NO_ANSWER =
  "The machine doesn't answer on this port. Check that it is switched on and that you picked its USB adapter.";
export const MSG_PORT_BUSY = "This port is already open (another plugin, tab or app?).";
export const MSG_UNPLUGGED = "The USB adapter was unplugged.";
export const MSG_HOMING = "Homing: the machine retracts fully…";
export const MSG_HOME_FAILED = "Homing didn't finish. Make sure nothing blocks the machine, then connect again.";
export const MSG_NO_HOLD = "The machine didn't take hold again after the pause. Press Reset alarm (it homes again).";
/** waiting for the machine to stand before letting go, at most */
export const STAND_TIMEOUT_MS = 800;

/** held: the servo holds the rod; free: servo off (and the brake released on a flat machine) */
export type Grip = "held" | "releasing" | "free" | "engaging";

export interface ShockspotPosition {
  /** where the rod is (or is estimated to be), mm from home */
  mm: number;
  grip: Grip;
  /** a real machine is connected */
  connected: boolean;
  /** the simulated machine of the preview drives this */
  virtual: boolean;
  /** easing in, 0..1 (1 = full) */
  ease: number;
}

export type ProbePhase = "idle" | "running" | "done" | "failed";
export interface ProbeState {
  phase: ProbePhase;
  message?: string;
}

export interface ShockspotDevice extends SelfTimedDevice {
  readonly kind: "shockspot";
  settings(): ShockspotSettings;
  /** stores a change of the settings (normalized); false when storing failed (it still applies until reload) */
  setSettings(patch: Partial<ShockspotSettings>): boolean;
  /** the open scene's softness override (0..100), undefined without one */
  sceneSoftness(): number | undefined;
  /** settings, scene softness or probe changed */
  onChange(cb: () => void): () => void;
  /** the search for the entry point; resolves with the entry point (mm) or rejects */
  findEntryPoint(): Promise<number>;
  cancelProbe(): void;
  probe(): ProbeState;
  /** the last status read from the machine, undefined while not connected */
  machine(): Status | undefined;
  /** the script's points (position 0..1), empty without a program */
  points(): readonly Point[];
  /** the rod now, real or simulated */
  position(): ShockspotPosition;
  /** drive a simulated machine while no real one is connected (the 3D preview) */
  simulate(on: boolean): void;
  resume(): Promise<void>;
  actions(): readonly DeviceAction[];
  dispose(): void;
}

export interface ShockspotOptions {
  serial?: SerialLike | null;
  storage?: StorageLike | null;
  /** React components handed in by register.ts */
  settingsPanel?: unknown;
  sceneOptionsPanel?: unknown;
  preview?: unknown;
}

function navigatorSerial(): SerialLike | undefined {
  const nav = globalThis.navigator as (Navigator & { serial?: SerialLike }) | undefined;
  return nav?.serial;
}

function defaultStorage(): StorageLike | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

function errText(e: unknown): string {
  return String((e && typeof e === "object" && "message" in e && (e as Error).message) || e);
}

function mapped(program: DeviceProgram | null, target: string): Point[] {
  if (!program) return [];
  for (const c of program.channels) {
    const m = program.mapping[c.id];
    if (!m || m.target !== target) continue;
    const mm = { invert: !!m.invert, min: clamp(num(m.min, 0), 0, 100), max: clamp(num(m.max, 100), 0, 100) };
    return c.actions.map((a) => ({ at: a.at, pos: applyChannelMap(a.pos, mm, c.inverted) / 100 }));
  }
  return [];
}

class ProbeCancelled extends Error {}

export function createShockspot(ctx: DriverContext, opts: ShockspotOptions = {}): ShockspotDevice {
  const inst = ctx.instance;
  const first = !inst || inst.ordinal <= 1;
  // worker-backed in the browser: a background tab doesn't hold the moves back
  const timers = deviceTimers(ctx.timers);
  const serial = opts.serial === null ? undefined : (opts.serial ?? navigatorSerial());
  const storage = opts.storage === null ? undefined : (opts.storage ?? defaultStorage());
  const portKey = instanceStorageKey(PORT_KEY, inst);
  const settingsKey = instanceStorageKey(SETTINGS_KEY, inst);
  const claims: InstanceClaims = ctx.claims ? instanceClaims(ctx.claims, inst?.id ?? SHOCKSPOT_KIND) : NO_CLAIMS;
  const statuses = createListeners<DeviceStatus>();
  const changes = createListeners<void>();
  const sleep = (ms: number) => new Promise<void>((r) => timers.setTimeout(r, ms));

  let settings: ShockspotSettings = loadSettings();
  let connection: DeviceStatus["connection"] = "disconnected";
  let message: string | undefined;
  let link: ModbusLink | null = null;
  let port: SerialPortLike | null = null;
  let generation = 0;
  let machine: Status | undefined;
  let lastPoll = -Infinity;
  let pendingMove: { targetMm: number; speed: number; accelG: number } | undefined;
  let pendingStop = false;
  let wakePump: (() => void) | undefined;
  let pumpPaused = false;
  let alarmed = false;
  let homing = false;
  let probe: ProbeState = { phase: "idle" };
  let probeCancel = false;
  let lastEmitted = "";

  let program: DeviceProgram | null = null;
  let points: Point[] = [];
  let softPoints: Point[] = [];
  let unclock: (() => void) | null = null;
  let tickTimer: unknown;
  let plan: PlannerState = IDLE;
  let halted = false;
  let testing = false;
  /** the last move, for estimating where the machine is between polls (and for the simulation) */
  let move = { start: -Infinity, fromMm: 0, toMm: 0, speed: 1, accelG: 0.3 };
  let grip: Grip = "held";
  /** a pause asked to let go; play or a seek clears it */
  let wantFree = false;
  /** when easing in started */
  let easeFrom = -Infinity;
  let virtual = false;

  function loadSettings(): ShockspotSettings {
    try {
      const s = storage?.getItem(settingsKey);
      return normalizeSettings(s ? JSON.parse(s) : undefined);
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  const busy = () => connection === "connected" || connection === "connecting";
  const simulating = () => virtual && !busy();
  const ready = () =>
    simulating() || (connection === "connected" && !!link && !homing && !alarmed && probe.phase !== "running");

  const still = (mm: number) => ({ start: -Infinity, fromMm: mm, toMm: mm, speed: 1, accelG: 0.3 });
  function moveDone(): boolean {
    return ctx.now() - move.start >= trapezoidMs(move.fromMm, move.toMm, move.speed, move.accelG);
  }
  function estimateMm(): number {
    // let go: wherever it is pushed
    if (grip !== "held" && machine && !simulating()) return machine.positionMm;
    if (moveDone()) {
      // settled: trust the machine's own reading when it has one
      if (machine && !machine.moving && !simulating()) return machine.positionMm;
      return move.toMm;
    }
    return trapezoidAt(move.fromMm, move.toMm, move.speed, move.accelG, ctx.now() - move.start);
  }

  function status(): DeviceStatus {
    const out: DeviceStatus = { connection };
    if (connection === "connected" || connection === "connecting") {
      out.device = `${LABEL} · ${STROKE_SIZES.find((s) => s.mm === settings.strokeMm)?.label ?? `${settings.strokeMm} mm`}`;
    }
    const msg = message ?? (homing ? MSG_HOMING : probe.phase === "running" ? probe.message : undefined);
    if (msg) out.message = msg;
    if (connection === "connected") out.output = { a: positionOf(estimateMm(), settings) };
    return out;
  }
  function emit(): void {
    const s = status();
    const key = JSON.stringify(s);
    if (key === lastEmitted) return;
    lastEmitted = key;
    statuses.emit(s);
  }
  function set(c: DeviceStatus["connection"], msg?: string): void {
    connection = c;
    message = msg;
    emit();
  }

  // ---- the line ---------------------------------------------------------------------

  async function coil(addr: number, on: boolean): Promise<void> {
    await link!.request(writeCoil(addr, on));
  }
  /** an edge-triggered coil: on, a short gap, off */
  async function pulse(addr: number): Promise<void> {
    await coil(addr, true);
    await sleep(20);
    await coil(addr, false);
  }
  async function readStatus(opts?: { retries?: number; timeoutMs?: number }): Promise<Status> {
    const s = parseStatus(await link!.request(readHolding(REG_STATUS, STATUS_LEN), opts));
    machine = s;
    lastPoll = ctx.now();
    onMachine(s);
    return s;
  }
  async function sendMove(targetMm: number, speed: number, accelG: number): Promise<void> {
    await link!.request(moveRequest(targetMm * 100, speed * 100, accelG * 100));
  }

  function onMachine(s: Status): void {
    if ((s.alarm !== 0 || s.emergencyStop) && !alarmed && !homing) {
      alarmed = true;
      halted = true;
      pendingMove = undefined;
      plan = IDLE;
      message = s.emergencyStop
        ? "Emergency stop: the machine stopped. Release it, then press Reset alarm."
        : `Alarm ${alarmText(s.alarm)}: the machine stopped. Press Reset alarm (devices page or navbar menu).`;
    }
    emit();
  }

  /** the loop that owns the line while connected: moves first, then the status poll */
  async function pump(gen: number): Promise<void> {
    while (link && gen === generation) {
      try {
        if (pumpPaused) {
          await waitPump(POLL_MS);
          continue;
        }
        if (pendingStop) {
          pendingStop = false;
          await pulse(COIL_DECEL_STOP);
          continue;
        }
        if (wantFree && grip === "held" && !alarmed && !homing) {
          await letGo();
          continue;
        }
        if (!wantFree && (grip === "free" || grip === "releasing") && !alarmed) {
          await takeHold();
          continue;
        }
        if (pendingMove) {
          const m = pendingMove;
          pendingMove = undefined;
          if (!alarmed) await sendMove(m.targetMm, m.speed, m.accelG);
          continue;
        }
        const since = ctx.now() - lastPoll;
        if (since >= POLL_MS) {
          await readStatus();
          continue;
        }
        await waitPump(POLL_MS - since);
      } catch (e) {
        if (gen !== generation) return;
        // a lost reply now and then is normal at 19200 baud; the link reports a real loss itself
        lastPoll = ctx.now();
        if (!link?.open()) return;
        console.warn("[toysync] Shockspot request failed", e);
      }
    }
  }
  function waitPump(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const timer = timers.setTimeout(() => {
        wakePump = undefined;
        resolve();
      }, Math.max(1, ms));
      wakePump = () => {
        timers.clearTimeout(timer);
        wakePump = undefined;
        resolve();
      };
    });
  }
  const kick = () => wakePump?.();

  /** once the machine stands: servo off, and on a flat machine the brake released */
  async function letGo(): Promise<void> {
    grip = "releasing";
    emit();
    const until = ctx.now() + STAND_TIMEOUT_MS;
    for (;;) {
      const s = await readStatus();
      if (!s.moving || ctx.now() >= until) break;
      await sleep(40);
      if (!wantFree) {
        grip = "held";
        return;
      }
    }
    await coil(COIL_SERVO, false);
    if (settings.liesFlat) await coil(COIL_BRAKE_RELEASE, true);
    grip = "free";
    emit();
  }

  /** brake on, servo on, and check that it holds; then ease in from where the rod is */
  async function takeHold(): Promise<void> {
    grip = "engaging";
    emit();
    try {
      await coil(COIL_BRAKE_RELEASE, false);
      await coil(COIL_SERVO, true);
      await sleep(100);
      const s = await readStatus();
      if (!s.servoOn) throw new Error(MSG_NO_HOLD);
      move = still(s.positionMm);
      grip = "held";
      plan = IDLE;
      easeFrom = ctx.now();
    } catch (e) {
      // Reset alarm runs the full start-up (brake, servo, homing)
      grip = "free";
      alarmed = true;
      halted = true;
      message = e instanceof Error && e.message === MSG_NO_HOLD ? MSG_NO_HOLD : `${MSG_NO_HOLD} (${errText(e)})`;
      throw e;
    } finally {
      emit();
    }
  }

  // ---- connecting ------------------------------------------------------------------

  async function home(): Promise<void> {
    homing = true;
    emit();
    try {
      await coil(COIL_HOME, false);
      await sleep(3);
      await coil(COIL_HOME, true);
      await sleep(200);
      const deadline = ctx.now() + HOME_TIMEOUT_MS;
      for (;;) {
        const s = await readStatus();
        if (s.homed && !s.homing && !s.moving) {
          move = still(s.positionMm);
          return;
        }
        if (s.alarm !== 0) throw new Error(`Alarm ${alarmText(s.alarm)} while homing.`);
        if (ctx.now() >= deadline) throw new Error(MSG_HOME_FAILED);
        await sleep(200);
      }
    } finally {
      homing = false;
      emit();
    }
  }

  /** reset alarm, Modbus control, servo on, home */
  async function startUp(): Promise<void> {
    await pulse(COIL_ALARM_RESET);
    await coil(COIL_MODBUS, true);
    await coil(COIL_BRAKE_RELEASE, false);
    await coil(COIL_SERVO, true);
    grip = "held";
    wantFree = false;
    await sleep(100);
    alarmed = false;
    message = undefined;
    await home();
  }

  async function openPort(p: SerialPortLike, quiet: boolean): Promise<boolean> {
    const key = portClaimKey(p);
    const other = claims.heldByOther(key);
    if (other !== undefined) {
      if (!quiet) set("error", alreadyConnectedMessage(other));
      return false;
    }
    if (p.readable) {
      if (!quiet) set("error", MSG_PORT_BUSY);
      return false;
    }
    claims.claim(key);
    set("connecting");
    let l: ModbusLink;
    try {
      l = await openModbusLink(p, timers);
    } catch (e) {
      claims.release(key);
      set(quiet ? "disconnected" : "error", quiet ? undefined : `Could not open the port: ${errText(e)}`);
      return false;
    }
    const gen = ++generation;
    link = l;
    port = p;
    machine = undefined;
    alarmed = false;
    grip = "held";
    wantFree = false;
    l.onLost(() => {
      if (gen === generation) void cleanup(MSG_UNPLUGGED);
    });
    try {
      // is this the machine at all? one quick question before anything moves
      await readStatus({ retries: 1, timeoutMs: 300 });
    } catch {
      await cleanup(quiet ? null : MSG_NO_ANSWER);
      return false;
    }
    try {
      storage?.setItem(portKey, portId(p));
    } catch {
      // not remembered: resume won't find it
    }
    try {
      set("connected");
      await startUp();
    } catch (e) {
      if (gen !== generation) return false;
      const why = errText(e);
      await cleanup(why.startsWith("Alarm") || why === MSG_HOME_FAILED ? why : `Starting the machine failed: ${why}`);
      return false;
    }
    if (gen !== generation) return false;
    halted = false;
    plan = IDLE;
    void pump(gen);
    updateLoop();
    emit();
    return true;
  }

  async function cleanup(reason: string | null): Promise<void> {
    generation++;
    const l = link;
    const p = port;
    link = null;
    port = null;
    machine = undefined;
    pendingMove = undefined;
    pendingStop = false;
    homing = false;
    alarmed = false;
    grip = "held";
    wantFree = false;
    probeCancel = true;
    kick();
    plan = IDLE;
    updateLoop();
    if (l) await l.close();
    if (p) claims.release(portClaimKey(p));
    set(reason ? "error" : "disconnected", reason ?? undefined);
  }

  // ---- playback ----------------------------------------------------------------------

  function softnessAt(t: number | undefined): number {
    if (softPoints.length && t !== undefined) {
      const v = positionAt(softPoints, t);
      if (v !== undefined) return v * 100;
    }
    return readSoftness(program?.options?.softness) ?? settings.softness;
  }

  const easeNow = () => easeFactor(ctx.now() - easeFrom, settings.easeInS);

  /** queues a move to mm from home within ms, eased in by factor ease (1 = the full settings) */
  function goTo(toMm: number, ms: number, softness: number, ease = 1): void {
    const from = estimateMm();
    const limit = settings.strokeMm - HARD_STOP_MARGIN_MM;
    const lim = easedLimits(softness, settings.maxSpeed, ease);
    const m = planMove(from, clamp(toMm, 0, limit), ms, lim.accelG, lim.maxSpeed);
    const target = clamp(m.targetMm, 0, limit);
    if (link) pendingMove = { targetMm: target, speed: m.speed, accelG: m.accelG };
    move = { start: ctx.now(), fromMm: from, toMm: target, speed: m.speed, accelG: m.accelG };
    kick();
    emit();
  }

  /** a pause: let go on a flat machine (real or simulated) */
  function requestFree(): void {
    if (!settings.liesFlat) return;
    wantFree = true;
    if (simulating()) grip = "free";
    kick();
    emit();
  }
  /** play, a seek, a test: hold again (the pump does it on the machine) */
  function requestHold(): void {
    wantFree = false;
    if (simulating() && grip !== "held") {
      grip = "held";
      plan = IDLE;
      easeFrom = ctx.now();
    }
    kick();
  }

  /** brake where the machine is now */
  function hold(): void {
    plan = IDLE;
    pendingMove = undefined;
    if (!link && !simulating()) return;
    const moving = !moveDone() || !!machine?.moving;
    if (!moving) return;
    const here = estimateMm();
    move = still(here);
    if (link) pendingStop = true;
    kick();
    emit();
  }

  const shouldTick = () => !!program && ready();

  function tick(): void {
    tickTimer = undefined;
    if (!shouldTick()) return;
    tickTimer = timers.setTimeout(tick, TICK_MS);
    const prog = program!;
    if (halted || testing || grip !== "held" || wantFree || points.length === 0 || !prog.clock.playing()) return;
    const t = prog.clock.scriptMs();
    if (t === undefined) return;
    const r = prog.clock.rate?.();
    const now = ctx.now();
    const mv = nextMove(points, t, now, typeof r === "number" ? r : 1, plan, MIN_MOVE_INTERVAL_MS);
    if (!mv) return;
    goTo(targetMm(mv.to, settings), mv.ms, softnessAt(t), easeNow());
    plan = { headingAt: mv.at, sentAt: now };
  }

  function updateLoop(): void {
    if (shouldTick() && tickTimer === undefined) tick();
    else if (!shouldTick() && tickTimer !== undefined) {
      timers.clearTimeout(tickTimer);
      tickTimer = undefined;
    }
  }

  function onClock(e: PlaybackEvent): void {
    if (e === "play" || e === "seek") {
      halted = alarmed;
      easeFrom = ctx.now();
      requestHold();
    }
    if (e === "play" || e === "seek" || e === "scene") plan = IDLE;
    if (e === "pause" || e === "ended") {
      hold();
      requestFree();
    }
  }

  function sweep(): void {
    if (!ready() || testing) return;
    testing = true;
    plan = IDLE;
    requestHold();
    const r = reach(settings);
    const soft = softnessAt(program?.clock.scriptMs());
    goTo(settings.originMm, TEST_STROKE_MS, soft);
    timers.setTimeout(() => {
      if (ready()) goTo(r.farMm, TEST_STROKE_MS, soft);
      timers.setTimeout(() => {
        if (ready()) goTo(settings.originMm, TEST_STROKE_MS, soft);
        timers.setTimeout(() => {
          testing = false;
        }, TEST_STROKE_MS + 100);
      }, TEST_STROKE_MS + 100);
    }, TEST_STROKE_MS + 100);
  }

  // ---- the entry point -----------------------------------------------------------

  async function moveAndWait(toMm: number, speed: number): Promise<number> {
    await sendMove(toMm, speed, PROBE.accelG);
    await sleep(100);
    const deadline = ctx.now() + PROBE.moveTimeoutMs;
    for (;;) {
      if (probeCancel) throw new ProbeCancelled();
      const s = await readStatus();
      if (s.alarm !== 0) throw new Error(`Alarm ${alarmText(s.alarm)} while moving to ${toMm} mm.`);
      if (s.inPosition && !s.moving) return s.positionMm;
      if (ctx.now() >= deadline) throw new Error(`The machine didn't reach ${toMm} mm.`);
      await sleep(50);
    }
  }

  /** steps from start to max; the first position where the machine springs back, undefined when none */
  async function scan(step: number, start: number, max: number): Promise<number | undefined> {
    for (let target = start; target <= max + step / 2; target += step) {
      if (probeCancel) throw new ProbeCancelled();
      const at = await moveAndWait(Math.min(target, max), PROBE.speed);
      probe = { phase: "running", message: `Finding the entry point… ${Math.round(at)} mm` };
      changes.emit();
      emit();
      await coil(COIL_SERVO, false);
      if (settings.liesFlat) await coil(COIL_BRAKE_RELEASE, true);
      await sleep(PROBE.releaseMs);
      let free = at;
      try {
        free = (await readStatus()).positionMm;
      } finally {
        if (settings.liesFlat) await coil(COIL_BRAKE_RELEASE, false);
        await coil(COIL_SERVO, true);
      }
      await sleep(PROBE.settleMs);
      if (at - free >= PROBE.springbackMm) return at;
    }
    return undefined;
  }

  async function findEntryPoint(): Promise<number> {
    if (!ready()) throw new Error("Connect the machine first.");
    hold();
    probeCancel = false;
    testing = false;
    probe = { phase: "running", message: "Finding the entry point: homing…" };
    pumpPaused = true;
    wantFree = false;
    changes.emit();
    emit();
    const gen = generation;
    try {
      if (grip !== "held") await takeHold();
      await home();
      const max = settings.strokeMm - HARD_STOP_MARGIN_MM;
      const coarse = await scan(PROBE.coarseStepMm, PROBE.coarseStepMm, max);
      if (coarse === undefined) throw new Error(`Nothing found up to ${max} mm. Move the machine closer and try again.`);
      const fine = (await scan(PROBE.fineStepMm, Math.max(0, coarse - PROBE.fineBackMm), coarse)) ?? coarse;
      const origin = Math.round(fine * 10) / 10;
      await moveAndWait(0, PROBE.returnSpeed);
      move = still(0);
      setSettings({ originMm: origin });
      probe = { phase: "done", message: `Entry point found at ${origin} mm.` };
      return origin;
    } catch (e) {
      const cancelled = e instanceof ProbeCancelled;
      probe = { phase: "failed", message: cancelled ? "Stopped." : errText(e) };
      // back to safety: retract slowly (unless the link is gone)
      if (gen === generation && link) {
        probeCancel = false;
        try {
          await coil(COIL_SERVO, true);
          await moveAndWait(0, PROBE.returnSpeed);
        } catch {
          // the status shows what is wrong
        }
      }
      throw cancelled ? new Error("Stopped.") : e;
    } finally {
      pumpPaused = false;
      probeCancel = false;
      kick();
      changes.emit();
      updateLoop();
      emit();
    }
  }

  async function resetAlarm(): Promise<void> {
    if (!link) return;
    pumpPaused = true;
    try {
      await startUp();
      // stays still until the next play or seek
      halted = true;
      plan = IDLE;
      easeFrom = ctx.now();
    } catch (e) {
      message = errText(e);
    } finally {
      pumpPaused = false;
      kick();
      updateLoop();
      emit();
    }
  }

  function setSettings(patch: Partial<ShockspotSettings>): boolean {
    settings = normalizeSettings({ ...settings, ...patch });
    // standing upright now: take hold again rather than leave it loose
    if (!settings.liesFlat && wantFree) requestHold();
    let ok = true;
    try {
      if (storage) storage.setItem(settingsKey, JSON.stringify(settings));
      else ok = false;
    } catch {
      ok = false;
    }
    changes.emit();
    emit();
    return ok;
  }

  return {
    kind: "shockspot",
    selfTimed: true,
    get id() {
      try {
        const known = storage?.getItem(portKey);
        if (known) return `${SHOCKSPOT_KIND}:${known}`;
      } catch {
        // fall through
      }
      return first ? SHOCKSPOT_KIND : inst.id;
    },
    // a dropped link is not retried behind the user's back: reconnecting homes the machine
    selfReconnects: true,
    async connect() {
      if (connection === "connected" || connection === "connecting") return;
      if (!serial) {
        set("error", globalThis.isSecureContext === false ? MSG_INSECURE : MSG_UNSUPPORTED);
        return;
      }
      try {
        const p = await serial.requestPort();
        await openPort(p, false);
      } catch (e) {
        if (e && typeof e === "object" && (e as Error).name === "NotFoundError") return; // picker cancelled
        set("error", errText(e));
      }
    },
    async resume() {
      if (!serial || connection === "connected" || connection === "connecting") return;
      try {
        const known = storage?.getItem(portKey);
        if (!known) return;
        for (const p of await serial.getPorts()) {
          if (busy()) return;
          if (p.readable || portId(p) !== known || claims.heldByOther(portClaimKey(p)) !== undefined) continue;
          if (await openPort(p, true)) return;
        }
      } catch (e) {
        console.warn("[toysync] Shockspot resume failed", e);
      }
    },
    disconnect() {
      if (!link) {
        if (connection === "error") set("disconnected");
        return;
      }
      const l = link;
      const gen = generation;
      probeCancel = true;
      hold();
      pumpPaused = true;
      void (async () => {
        try {
          await l.request(writeCoil(COIL_DECEL_STOP, true));
          await l.request(writeCoil(COIL_DECEL_STOP, false));
          // never leave the brake released behind a closed port
          await l.request(writeCoil(COIL_BRAKE_RELEASE, false));
          // servo off: the holding brake engages
          await l.request(writeCoil(COIL_SERVO, false));
        } catch {
          // closing anyway
        }
        pumpPaused = false;
        if (gen === generation) await cleanup(null);
      })();
    },
    status,
    onStatus: (cb) => statuses.add(cb),
    drive() {
      // self-timed: follows the program's clock
    },
    nudge: () => false,
    test: () => sweep(),
    testChannel: () => sweep(),
    stopNow() {
      halted = true;
      testing = false;
      probeCancel = true;
      hold();
    },
    setProgram(next) {
      const prev = program;
      if (!next) {
        if (!prev) return;
        unclock?.();
        unclock = null;
        program = null;
        points = [];
        softPoints = [];
        hold();
        updateLoop();
        changes.emit();
        return;
      }
      if (!prev || prev.clock !== next.clock) {
        unclock?.();
        unclock = next.clock.onChange(onClock);
      }
      if (!prev || prev.sceneId !== next.sceneId) halted = alarmed;
      program = next;
      points = mapped(next, POSITION_TARGET);
      softPoints = mapped(next, SOFTNESS_TARGET);
      plan = IDLE;
      updateLoop();
      changes.emit();
    },
    mappingTargets: () => SHOCKSPOT_TARGETS,
    defaultMapping(channels: readonly ScriptChannel[]): Record<string, ChannelMapping> {
      const c = findChannel(channels, STROKE_CHANNEL);
      return c ? { [c.id]: { target: POSITION_TARGET } } : {};
    },
    actions() {
      if (!link) return [];
      const out: DeviceAction[] = [];
      if (alarmed) out.push({ id: "reset", label: "Reset alarm", run: () => void resetAlarm() });
      return out;
    },
    settings: () => settings,
    setSettings,
    sceneSoftness: () => readSoftness(program?.options?.softness),
    onChange: (cb) => changes.add(cb),
    findEntryPoint,
    cancelProbe() {
      probeCancel = true;
    },
    probe: () => probe,
    machine: () => machine,
    points: () => points,
    position: () => ({
      mm: estimateMm(),
      grip,
      connected: connection === "connected",
      virtual: simulating(),
      ease: easeNow(),
    }),
    simulate(on: boolean) {
      if (virtual === on) return;
      virtual = on;
      if (simulating()) {
        grip = "held";
        wantFree = false;
        move = still(estimateMm());
        easeFrom = ctx.now();
      }
      plan = IDLE;
      updateLoop();
      emit();
    },
    forget() {
      try {
        storage?.removeItem?.(portKey);
      } catch {
        // nothing to forget
      }
    },
    dispose() {
      unclock?.();
      unclock = null;
      program = null;
      if (tickTimer !== undefined) timers.clearTimeout(tickTimer);
      tickTimer = undefined;
      if (link) void cleanup(null);
    },
    settingsPanel: opts.settingsPanel,
    sceneOptionsPanel: opts.sceneOptionsPanel,
    preview: opts.preview,
  };
}
