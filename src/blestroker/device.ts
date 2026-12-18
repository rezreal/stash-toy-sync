// A Bluetooth LE stroker of a family in protocols.ts as a self-timed
// ToyDevice (one kind per family: "kiiroo-stroker", "handy", …). Like TCode
// it reads the scene's script and clock itself instead of DriveFrames: the
// channel mapped to "position" (by default the stroke), after invert and
// range, is sent as moves (planner.ts) every time the script passes a point.
//
// - The link is the shared one (src/ble/link.ts): picker, resume,
//   reconnect, claims, one write at a time.
// - Pause, the end, a closed scene and stopNow() hold the toy where it is
//   (one short move to its current position); seek and play start over from
//   the next point.
// - Strength and Minimum level are vibrator settings and don't apply; the
//   mapping's range and invert set the stroke.
import { createBleLink, deviceKey, type BleLinkOptions, type LinkStatus } from "../ble/link.ts";
import type { Variant } from "../ble/protocol.ts";
import { instanceClaims } from "../devices/claims.ts";
import { instanceStorageKey } from "../devices/instances.ts";
import type { DriverContext } from "../devices/registry.ts";
import type {
  ChannelMapping,
  DeviceKind,
  DeviceProgram,
  DeviceStatus,
  MappingTarget,
  PlaybackEvent,
  ScriptChannel,
  SelfTimedDevice,
} from "../devices/types.ts";
import { findChannel, STROKE_CHANNEL } from "../mapping/channels.ts";
import { applyChannelMap, clamp, num } from "../tcode/core.ts";
import { deviceTimers } from "../util/bgtimers.ts";
import { createListeners } from "../util/timers.ts";
import { IDLE, nextMove, type PlannerState, type Point } from "./planner.ts";
import type { BleStrokerProtocol } from "./protocols.ts";

export const POSITION_TARGET = "position";
export const STROKER_TARGETS: readonly MappingTarget[] = Object.freeze([{ id: POSITION_TARGET, label: "Position", group: "Linear" }]);
/** how often playback is checked for the next point */
export const TICK_MS = 20;
/** one Test stroke, each way */
export const TEST_STROKE_MS = 700;

export interface BleStrokerDevice extends SelfTimedDevice {
  readonly kind: DeviceKind;
  /** the mapped script as points (positions 0..1), empty without a program or mapping */
  points(): readonly Point[];
  /** where the toy is heading now, 0..1 (estimated between moves) */
  position(): number;
}

export interface BleStrokerOptions {
  linkOptions?: Partial<Omit<BleLinkOptions<Variant>, "protocol">>;
}

/** the points of the channel mapped to position (the first one when several are) */
export function mappedPoints(program: DeviceProgram | null): Point[] {
  if (!program) return [];
  for (const c of program.channels) {
    const m = program.mapping[c.id];
    if (!m || m.target !== POSITION_TARGET) continue;
    const mm = { invert: !!m.invert, min: clamp(num(m.min, 0), 0, 100), max: clamp(num(m.max, 100), 0, 100) };
    return c.actions.map((a) => ({ at: a.at, pos: applyChannelMap(a.pos, mm, c.inverted) / 100 }));
  }
  return [];
}

/**
 * What a stroker device drives: a Bluetooth link with a protocol
 * (createBleStroker) or another transport (src/intiface). Same connection
 * contract as the link: connect() never rejects, onUp after a fresh link.
 */
export interface StrokerBackend {
  connect(): Promise<void>;
  resume(): Promise<void>;
  disconnect(): Promise<void>;
  ready(): boolean;
  /**
   * sends one move to `to` (0..1) within `ms`; `distFrom` is where the toy
   * is taken to start (for toys that take a speed). Resolves once written;
   * undefined when there was nothing to send.
   */
  move(to: number, ms: number, distFrom: number): Promise<void> | undefined;
  /** the fewest ms between two moves */
  readonly minIntervalMs: number;
  status(): LinkStatus;
  onStatus(cb: (s: LinkStatus) => void): () => void;
  onUp(cb: () => void): () => void;
  deviceId(): string | undefined;
  forget(): void;
  release(): void;
}

export function createBleStroker(p: BleStrokerProtocol<any>, ctx: DriverContext, opts: BleStrokerOptions = {}): BleStrokerDevice {
  const inst = ctx.instance;
  const link = createBleLink<Variant>({
    protocol: p,
    timers: ctx.timers,
    storageKey: instanceStorageKey(deviceKey(p), inst),
    claims: instanceClaims(ctx.claims, inst?.id ?? p.kind),
    nameFallback: !inst || inst.ordinal <= 1,
    ...opts.linkOptions,
  });
  return createStroker(p, ctx, {
    connect: () => link.connect(),
    resume: () => link.resume(),
    disconnect: () => link.disconnect(),
    ready: () => link.ready(),
    move(to, ms, distFrom) {
      const writes = p.move(to, ms, distFrom, link.variant());
      return writes.length ? link.enqueue(writes) : undefined;
    },
    minIntervalMs: p.minIntervalMs,
    status: () => link.status(),
    onStatus: (cb) => link.onStatus(cb),
    onUp: (cb) => link.onUp(cb),
    deviceId: () => link.deviceId(),
    forget: () => link.forget(),
    release: () => link.release(),
  });
}

/** a self-timed stroker on any backend; info names the kind and the fallback display name */
export function createStroker(info: { kind: DeviceKind; label: string }, ctx: DriverContext, link: StrokerBackend): BleStrokerDevice {
  const p = info;
  const inst = ctx.instance;
  const first = !inst || inst.ordinal <= 1;
  // worker-backed in the browser: a background tab doesn't slow the strokes down
  const timers = deviceTimers(ctx.timers);
  const statuses = createListeners<DeviceStatus>();
  let lastEmitted = "";

  let program: DeviceProgram | null = null;
  let points: Point[] = [];
  let unclock: (() => void) | null = null;
  let tickTimer: unknown;
  let plan: PlannerState = IDLE;
  let halted = false;
  let testing = false;
  let busy = false;
  /** the last move: real start time, from, to, duration */
  let move = { start: -Infinity, from: 0, to: 0, ms: 1 };

  function position(): number {
    const t = (ctx.now() - move.start) / move.ms;
    if (!(t < 1)) return move.to;
    return move.from + (move.to - move.from) * Math.max(0, t);
  }

  function status(): DeviceStatus {
    const s = link.status();
    const out: DeviceStatus = { connection: s.connection };
    if (s.device) out.device = s.device;
    else if (s.connection === "connected") out.device = p.label;
    if (s.battery !== undefined) out.battery = s.battery;
    if (s.message) out.message = s.message;
    if (s.connection === "connected") out.output = { a: move.to };
    return out;
  }
  function emit(): void {
    const s = status();
    const key = JSON.stringify(s);
    if (key === lastEmitted) return;
    lastEmitted = key;
    statuses.emit(s);
  }

  /**
   * sends one move (skipped while a write is in flight: the next tick tries
   * again); true when sent. `distFrom` is what the protocol measures the
   * distance (and so the speed) from: by default where the toy is now.
   */
  function send(to: number, ms: number, distFrom?: number): boolean {
    if (!link.ready() || busy) return false;
    const from = position();
    const sent = link.move(to, ms, distFrom ?? from);
    move = { start: ctx.now(), from, to, ms: Math.max(1, ms) };
    if (sent) {
      busy = true;
      sent
        .catch(() => undefined)
        .finally(() => {
          busy = false;
        });
    }
    emit();
    return true;
  }

  /** stop where the toy is now */
  function hold(): void {
    plan = IDLE;
    if (ctx.now() - move.start >= move.ms) return; // not moving
    // to where it is now; the distance counts from where it was heading, so the command isn't empty
    send(position(), link.minIntervalMs, move.to);
  }

  function shouldTick(): boolean {
    return !!program && link.ready();
  }

  function tick(): void {
    tickTimer = undefined;
    if (!shouldTick()) return;
    tickTimer = timers.setTimeout(tick, TICK_MS);
    const prog = program!;
    if (halted || testing || points.length === 0 || !prog.clock.playing()) return;
    const t = prog.clock.scriptMs();
    if (t === undefined) return;
    const r = prog.clock.rate?.();
    const now = ctx.now();
    const mv = nextMove(points, t, now, typeof r === "number" ? r : 1, plan, link.minIntervalMs);
    if (mv && send(mv.to, mv.ms)) plan = { headingAt: mv.at, sentAt: now };
  }

  function updateLoop(): void {
    if (shouldTick() && tickTimer === undefined) tick();
    else if (!shouldTick() && tickTimer !== undefined) {
      timers.clearTimeout(tickTimer);
      tickTimer = undefined;
    }
  }

  function onClock(e: PlaybackEvent): void {
    if (e === "play" || e === "seek") halted = false;
    if (e === "play" || e === "seek" || e === "scene") plan = IDLE;
    if (e === "pause" || e === "ended") hold();
  }

  link.onStatus(() => {
    if (!link.ready()) {
      busy = false;
      plan = IDLE;
    }
    updateLoop();
    emit();
  });
  link.onUp(() => {
    // the toy's position is unknown after a fresh link: the next move starts from the bottom estimate
    move = { start: -Infinity, from: 0, to: 0, ms: 1 };
    plan = IDLE;
    updateLoop();
  });

  function sweep(lo: number, hi: number): void {
    if (!link.ready() || testing) return;
    testing = true;
    plan = IDLE;
    const steps: [number, number][] = [
      [hi, TEST_STROKE_MS],
      [lo, TEST_STROKE_MS],
    ];
    const run = (i: number) => {
      if (i >= steps.length) {
        testing = false;
        return;
      }
      const [to, ms] = steps[i]!;
      send(to, ms);
      timers.setTimeout(() => run(i + 1), ms + 100);
    };
    run(0);
  }

  return {
    kind: p.kind,
    selfTimed: true,
    get id() {
      return link.deviceId() ?? (first ? p.kind : inst.id);
    },
    selfReconnects: true,
    connect: () => link.connect(),
    resume: () => link.resume(),
    disconnect() {
      hold();
      void link.disconnect();
    },
    status,
    onStatus: (cb) => statuses.add(cb),
    drive() {
      // self-timed: follows the program's clock, not the engine's DriveFrames
    },
    nudge: () => false,
    test: () => sweep(0, 1),
    testChannel(channelId) {
      if (!program) return;
      const c = program.channels.find((x) => x.id === channelId);
      const m = c ? program.mapping[c.id] : undefined;
      if (!c || !m || m.target !== POSITION_TARGET) return;
      const mm = { invert: !!m.invert, min: clamp(num(m.min, 0), 0, 100), max: clamp(num(m.max, 100), 0, 100) };
      sweep(applyChannelMap(0, mm, c.inverted) / 100, applyChannelMap(100, mm, c.inverted) / 100);
    },
    stopNow() {
      halted = true;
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
        hold();
        updateLoop();
        return;
      }
      if (!prev || prev.clock !== next.clock) {
        unclock?.();
        unclock = next.clock.onChange(onClock);
      }
      if (!prev || prev.sceneId !== next.sceneId) halted = false;
      program = next;
      points = mappedPoints(next);
      plan = IDLE;
      updateLoop();
    },
    mappingTargets: () => STROKER_TARGETS,
    defaultMapping(channels: readonly ScriptChannel[]): Record<string, ChannelMapping> {
      const c = findChannel(channels, STROKE_CHANNEL);
      return c ? { [c.id]: { target: POSITION_TARGET } } : {};
    },
    points: () => points,
    position,
    forget: () => link.forget(),
    dispose() {
      unclock?.();
      unclock = null;
      program = null;
      if (tickTimer !== undefined) timers.clearTimeout(tickTimer);
      tickTimer = undefined;
      link.release();
    },
  };
}
