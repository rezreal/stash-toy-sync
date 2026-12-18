// Timers that keep their time in a background tab. Chrome holds a hidden
// tab's setTimeout to about once a second, which would make a self-timed
// device (a stroker, the Shockspot) stutter while stash plays in another tab
// or window behind. Timers inside a Web Worker are not held back, so every
// setTimeout here is also handed to one small shared Blob worker (stash's
// CSP allows worker-src blob:, as for the Coyote's ticker); whichever fires
// first, the worker's or the page's own, runs the callback, the other is
// dropped. Without Worker, or when the worker fails, the page's timers alone
// do the job, exactly as before.
import { GLOBAL_TIMERS, type Timers } from "./timers.ts";

/** the parts of a Worker used here */
export interface TimerWorkerLike {
  postMessage(msg: unknown): void;
  terminate(): void;
  onmessage: ((e: { data: unknown }) => void) | null;
  onerror: ((e: unknown) => void) | null;
}
export type TimerWorkerCtor = new (url: string) => TimerWorkerLike;

export const TIMER_WORKER_SOURCE = "onmessage=function(e){var d=e.data;setTimeout(function(){postMessage(d[0])},d[1])};";

export interface BackgroundTimerOptions {
  /** the Worker constructor; default globalThis.Worker; null = never use a worker */
  worker?: TimerWorkerCtor | null;
  createObjectURL?: (b: Blob) => string;
}

interface Pending {
  fn: () => void;
  page: unknown;
}

/** a Timers that also asks a worker to wake it; one worker serves all timers made by one call */
export function createBackgroundTimers(base: Timers, opts: BackgroundTimerOptions = {}): Timers & { dispose(): void } {
  const plain = { setTimeout: base.setTimeout.bind(base), clearTimeout: base.clearTimeout.bind(base), dispose() {} };
  const Ctor = opts.worker === null ? undefined : (opts.worker ?? (globalThis as { Worker?: TimerWorkerCtor }).Worker);
  const createUrl = opts.createObjectURL ?? (typeof URL !== "undefined" ? URL.createObjectURL?.bind(URL) : undefined);
  if (typeof Ctor !== "function" || typeof createUrl !== "function" || typeof Blob !== "function") return plain;
  let worker: TimerWorkerLike | undefined;
  try {
    worker = new Ctor(createUrl(new Blob([TIMER_WORKER_SOURCE], { type: "text/javascript" })));
  } catch {
    return plain;
  }
  const pending = new Map<number, Pending>();
  let nextId = 1;
  let broken = false;
  const fire = (id: number) => {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    base.clearTimeout(p.page);
    p.fn();
  };
  worker.onmessage = (e) => fire(Number(e.data));
  worker.onerror = () => {
    // e.g. a CSP without blob: workers: the page's own timers are still armed
    broken = true;
  };
  return {
    setTimeout(fn, ms) {
      const id = nextId++;
      const page = base.setTimeout(() => fire(id), ms);
      pending.set(id, { fn, page });
      if (!broken) {
        try {
          worker!.postMessage([id, Math.max(0, ms)]);
        } catch {
          broken = true;
        }
      }
      return id;
    },
    clearTimeout(handle) {
      const p = pending.get(handle as number);
      if (!p) return;
      pending.delete(handle as number);
      base.clearTimeout(p.page);
    },
    dispose() {
      for (const p of pending.values()) base.clearTimeout(p.page);
      pending.clear();
      try {
        worker!.terminate();
      } catch {
        // gone already
      }
    },
  };
}

let shared: (Timers & { dispose(): void }) | undefined;

/**
 * Background-proof timers for a device: the page's own timers get one worker
 * shared by all devices; any other Timers (a fake clock in tests) is used as it is.
 */
export function deviceTimers(base: Timers): Timers {
  if (base !== GLOBAL_TIMERS) return base;
  shared ??= createBackgroundTimers(GLOBAL_TIMERS);
  return shared;
}
