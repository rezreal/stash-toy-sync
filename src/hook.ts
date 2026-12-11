// The contract other plugins (e.g. Skilltree) use, version 2. See README.md,
// "Hook contract":
// - window "toysync:gain" CustomEvent { source, gain | null } -> gain
//   combiner (product of sources); the legacy "lovense:gain" is an alias
// - window "toysync:nudge" CustomEvent { source, reason } -> one nudge on
//   every device that has one, through the nudge limiter (sync/nudge.ts);
//   every request is answered with "toysync:nudge-result"
// - window "toysync:status" CustomEvent { devices, frame, gain } whenever a
//   device's status changes; changes of the output alone (frame, meters) at
//   most every 200 ms (5/s), the latest always delivered
// - window "toysync:sensor" CustomEvent { instanceId, name, kind, pressure,
//   at } for every reading of an input device (the Civet: 10 per second)
// - window "toysync:edging" CustomEvent { source, allow: true | false | null }
//   -> the edging controller (src/edging/controller.ts): a plugin allows or
//   denies release; it answers with "toysync:approach" { at, density,
//   threshold, share } when the contraction density (per minute) climbs to
//   the nudge level, "toysync:edge" { at, density, threshold, edges } for
//   every edge it held and "toysync:orgasm" { at, allowed,
//   rhythmic } for every orgasm it detected; "toysync:status" carries
//   `edging` { armed, phase, density, threshold, gain, edges, peak, contractions, rate }
// - legacy "lovense:status" { ...Lovense status } for one more version
//   (device entries carry instanceId and name: several devices of one kind
//   are possible)
// - window.stashToySync = { version: 2, status(), connect(kindOrInstanceId) }
// - window.stashLovense = { version: 1, status(), connect() }, deprecated
import type { DeviceEntry, SensorEvent } from "./devices/manager.ts";
import type { DriveFrame } from "./devices/types.ts";
import type { ApproachEvent, EdgeEvent, EdgingStatus, OrgasmEvent } from "./edging/controller.ts";
import type { LovenseStatus } from "./lovense/device.ts";
import { listenGainEvents, type EventTargetLike, type GainCombiner } from "./sync/gain.ts";
import type { NudgeDrop, NudgeLimiter } from "./sync/nudge.ts";
import { defaultNow, GLOBAL_TIMERS, type Timers } from "./util/timers.ts";

export const STATUS_EVENT = "toysync:status";
export const LEGACY_STATUS_EVENT = "lovense:status";
export const NUDGE_EVENT = "toysync:nudge";
export const NUDGE_RESULT_EVENT = "toysync:nudge-result";
export const SENSOR_EVENT = "toysync:sensor";
export const EDGING_EVENT = "toysync:edging";
export const APPROACH_EVENT = "toysync:approach";
export const EDGE_EVENT = "toysync:edge";
export const ORGASM_EVENT = "toysync:orgasm";
/** output-only status events are at most this often (5 per second) */
export const LEVEL_EVENT_MIN_MS = 200;

export interface ToySyncStatus {
  devices: DeviceEntry[];
  /** the frame last sent to the devices; null = silence (nothing playing, paused, stopped) */
  frame: DriveFrame | null;
  /** the effective hook gain, 0..1 */
  gain: number;
  /** edging (holding the output at the edge from a pressure sensor); absent in builds without it */
  edging?: EdgingStatus;
}

export interface StashToySyncApi {
  version: 2;
  status(): ToySyncStatus;
  /**
   * Must be called from a user gesture (a click) the first time: it may open
   * the Bluetooth picker. Takes a device kind (its first instance) or an
   * instance id ("coyote-v3:2"). Default "lovense".
   */
  connect(kindOrInstanceId?: string): void;
}

/** the Lovense Sync 0.1 API, kept as window.stashLovense for one version */
export interface StashLovenseApi {
  version: 1;
  deprecated: true;
  status(): LovenseStatus;
  connect(): void;
}

export interface NudgeDetail {
  source: string;
  reason: string;
}

export interface NudgeResultDetail extends NudgeDetail {
  accepted: boolean;
  /** why it was dropped (accepted = false) */
  dropped?: NudgeDrop | "invalid";
  /** how many devices nudged (accepted = true; 0 when none can nudge) */
  devices?: number;
}

export interface DispatchTarget extends EventTargetLike {
  dispatchEvent(e: Event): boolean;
}

export interface StatusBroadcaster<T> {
  push(s: T): void;
  dispose(): void;
}

export interface BroadcasterOptions<T> {
  event: string;
  /** a key of the parts that are sent right away when they change */
  stable(s: T): string;
  timers?: Timers;
  now?: () => number;
  minIntervalMs?: number;
}

/**
 * Dispatches `event` on `target`: a change of the stable parts right away,
 * changes of the rest (levels, meters) at most every minIntervalMs, the
 * latest always delivered.
 */
export function createStatusBroadcaster<T>(target: DispatchTarget, opts: BroadcasterOptions<T>): StatusBroadcaster<T> {
  const timers = opts.timers ?? GLOBAL_TIMERS;
  const now = opts.now ?? defaultNow;
  const minMs = opts.minIntervalMs ?? LEVEL_EVENT_MIN_MS;
  let last: T | undefined;
  let lastFull = "";
  let lastAt = -Infinity;
  let latest: T | undefined;
  let timer: unknown;

  function flush(): void {
    if (timer !== undefined) timers.clearTimeout(timer);
    timer = undefined;
    if (latest === undefined) return;
    last = latest;
    lastFull = JSON.stringify(latest);
    lastAt = now();
    try {
      // a copy: listeners can't change what the plugin holds
      target.dispatchEvent(new CustomEvent(opts.event, { detail: JSON.parse(lastFull) as T }));
    } catch (err) {
      console.error("[toysync] status event failed", err);
    }
  }

  return {
    push(s) {
      latest = s;
      if (last === undefined || opts.stable(last) !== opts.stable(s)) return flush();
      if (lastFull === JSON.stringify(s)) {
        // back to what was last sent: nothing pending to tell
        if (timer !== undefined) timers.clearTimeout(timer);
        timer = undefined;
        return;
      }
      const wait = lastAt + minMs - now();
      if (wait <= 0) flush();
      else if (timer === undefined) timer = timers.setTimeout(flush, wait);
    },
    dispose() {
      if (timer !== undefined) timers.clearTimeout(timer);
      timer = undefined;
    },
  };
}

/** the stable part of a toysync:status: everything but the frame values, the meters and sensor readings */
export function stableToySyncKey(s: ToySyncStatus): string {
  return JSON.stringify({
    devices: s.devices.map((d) => {
      const { output: _output, sensor: _sensor, ...rest } = d.status;
      return { instanceId: d.instanceId, name: d.name, kind: d.kind, id: d.id, status: rest };
    }),
    gain: s.gain,
    // the density moves all the time: only what edging is doing is a change of its own
    edging: s.edging && [s.edging.armed, s.edging.phase, s.edging.edges, s.edging.threshold],
    silent: s.frame === null,
  });
}

/** the stable part of a legacy lovense:status: everything but the level */
export function stableLovenseKey(s: LovenseStatus): string {
  const { level: _level, ...rest } = s;
  return JSON.stringify(rest);
}

export interface HookDeps {
  manager: {
    statuses(): DeviceEntry[];
    onChange(cb: (entries: DeviceEntry[]) => void): () => void;
    /** a kind names its first instance */
    connect(instanceId: string): Promise<void>;
    nudgeAll(): number;
    /** readings of input devices (sensors); without it no "toysync:sensor" events */
    onReading?(cb: (e: SensorEvent) => void): () => void;
  };
  engine: {
    frame(): DriveFrame | null;
    onFrame(cb: (f: DriveFrame | null) => void): () => void;
  };
  gains: GainCombiner;
  nudges: NudgeLimiter;
  /** edging: plugins allow or deny release, and hear of edges and orgasms */
  edging?: {
    setAllow(source: unknown, allow: unknown): boolean;
    status(): EdgingStatus;
    onChange(cb: (s: EdgingStatus) => void): () => void;
    onApproach?(cb: (e: ApproachEvent) => void): () => void;
    onEdge(cb: (e: EdgeEvent) => void): () => void;
    onOrgasm(cb: (e: OrgasmEvent) => void): () => void;
  };
  /** a scene is open in the player */
  sceneOpen(): boolean;
  /** the Lovense driver's own status, for the legacy event and window.stashLovense */
  legacy?: {
    status(): LovenseStatus;
    onStatus(cb: (s: LovenseStatus) => void): () => void;
    connect(): void;
  };
  timers?: Timers;
  now?: () => number;
}

export type HookWindow = DispatchTarget & { stashToySync?: StashToySyncApi; stashLovense?: StashLovenseApi };

/** a request's detail, or undefined when it isn't { source: non-empty string, reason?: string } */
export function readNudgeDetail(detail: unknown): NudgeDetail | undefined {
  if (!detail || typeof detail !== "object") return undefined;
  const d = detail as Partial<Record<keyof NudgeDetail, unknown>>;
  if (typeof d.source !== "string" || d.source.trim() === "") return undefined;
  return { source: d.source.trim(), reason: typeof d.reason === "string" ? d.reason : "" };
}

/** installs the listeners, the status events and the window APIs; returns an uninstall */
export function installHook(win: HookWindow, deps: HookDeps): () => void {
  const stops: (() => void)[] = [];
  stops.push(listenGainEvents(win, deps.gains));

  const edging = deps.edging;
  const status = (): ToySyncStatus => ({
    devices: deps.manager.statuses(),
    frame: deps.engine.frame(),
    gain: deps.gains.gain(),
    ...(edging ? { edging: edging.status() } : {}),
  });
  const broadcaster = createStatusBroadcaster<ToySyncStatus>(win, {
    event: STATUS_EVENT,
    stable: stableToySyncKey,
    timers: deps.timers,
    now: deps.now,
  });
  const push = () => broadcaster.push(status());
  stops.push(deps.manager.onChange(push), deps.engine.onFrame(push), deps.gains.onChange(push));
  stops.push(() => broadcaster.dispose());

  if (edging) {
    const send = (event: string, detail: unknown) => {
      try {
        win.dispatchEvent(new CustomEvent(event, { detail }));
      } catch (err) {
        console.error(`[toysync] ${event} event failed`, err);
      }
    };
    const onEdging = (e: Event) => {
      const detail = (e as CustomEvent<{ source?: unknown; allow?: unknown } | undefined>).detail;
      if (!detail || typeof detail !== "object") return;
      if (!edging.setAllow(detail.source, detail.allow === undefined ? undefined : detail.allow)) {
        console.info("[toysync] edging request ignored: it needs { source, allow: true | false | null }", detail);
      }
    };
    win.addEventListener(EDGING_EVENT, onEdging);
    stops.push(
      () => win.removeEventListener(EDGING_EVENT, onEdging),
      edging.onChange(push),
      edging.onApproach?.((d) => send(APPROACH_EVENT, { ...d })) ?? (() => undefined),
      edging.onEdge((d) => send(EDGE_EVENT, { ...d })),
      edging.onOrgasm((d) => send(ORGASM_EVENT, { ...d })),
    );
  }

  if (deps.manager.onReading) {
    stops.push(
      deps.manager.onReading((r) => {
        try {
          win.dispatchEvent(new CustomEvent(SENSOR_EVENT, { detail: { ...r } }));
        } catch (err) {
          console.error("[toysync] sensor event failed", err);
        }
      }),
    );
  }

  const answer = (d: NudgeResultDetail) => {
    try {
      win.dispatchEvent(new CustomEvent(NUDGE_RESULT_EVENT, { detail: d }));
    } catch (err) {
      console.error("[toysync] nudge result event failed", err);
    }
  };
  const onNudge = (e: Event) => {
    const raw = (e as CustomEvent<unknown>).detail;
    const detail = readNudgeDetail(raw);
    if (!detail) {
      console.info("[toysync] nudge dropped: the request needs { source, reason }", raw);
      answer({ source: "", reason: "", accepted: false, dropped: "invalid" });
      return;
    }
    const decision = deps.nudges.request(deps.sceneOpen());
    if (!decision.ok) {
      console.info(`[toysync] nudge from ${detail.source} (${detail.reason || "no reason"}) dropped: ${decision.dropped}`);
      answer({ ...detail, accepted: false, dropped: decision.dropped });
      return;
    }
    const devices = deps.manager.nudgeAll();
    answer({ ...detail, accepted: true, devices });
  };
  win.addEventListener(NUDGE_EVENT, onNudge);
  stops.push(() => win.removeEventListener(NUDGE_EVENT, onNudge));

  const api: StashToySyncApi = {
    version: 2,
    status,
    connect: (kindOrInstanceId = "lovense") => {
      // the first instance of a kind has the kind as its id
      void deps.manager.connect(String(kindOrInstanceId));
    },
  };
  win.stashToySync = api;
  stops.push(() => {
    if (win.stashToySync === api) delete win.stashToySync;
  });

  const legacy = deps.legacy;
  if (legacy) {
    const legacyBroadcaster = createStatusBroadcaster<LovenseStatus>(win, {
      event: LEGACY_STATUS_EVENT,
      stable: stableLovenseKey,
      timers: deps.timers,
      now: deps.now,
    });
    stops.push(legacy.onStatus((s) => legacyBroadcaster.push(s)), () => legacyBroadcaster.dispose());
    // deprecated alias for plugins written against Lovense Sync 0.1
    const old: StashLovenseApi = { version: 1, deprecated: true, status: () => legacy.status(), connect: () => legacy.connect() };
    win.stashLovense = old;
    stops.push(() => {
      if (win.stashLovense === old) delete win.stashLovense;
    });
  }

  return () => {
    for (const stop of stops.splice(0)) stop();
  };
}
