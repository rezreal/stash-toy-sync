// Toy Sync's panel in the headset: registered with stash-webxr's
// stashXR.hud() while an immersive session runs (follow.ts reports it),
// removed when it ends or the contract goes. The panel is painted from
// hudModel() (hudView.ts) every REDRAW_MS, uploaded only when it changed;
// the device status changes at most a few times a second anyway. A select on
// it is hit-tested against the same widgets: Stop does what Stop under the
// player does.
//
// Two canvases of fixed size, one per mode (full panel, one line): the HUD is
// registered again when the mode changes, never resized (a resized canvas
// would change an uploaded texture's size). Without hud() in the contract
// there is no panel. Its colors are stash-webxr's console's (palette(),
// read once per session) where it has them, else Toy Sync's own.
import type { IntervalTimers } from "../player/host.ts";
import type { StashXRLike, XRHudHandle } from "./contract.ts";
import { DEFAULT_HUD_COLORS, HUD_WIDTH_M, hudColors, hudHit, hudModel, paintHud, type CanvasLike, type HudColors, type HudMode, type HudModel, type HudState } from "./hudView.ts";

export const REDRAW_MS = 200;

export interface CanvasHandle {
  canvas: HTMLCanvasElement;
  ctx: CanvasLike;
}

export interface VrHudDeps {
  state(): HudState;
  /** Stop: output 0 everywhere, disconnect every device */
  stop(): void;
  /** a canvas of this size and its 2D context (null: no canvas, no panel) */
  makeCanvas(width: number, height: number): CanvasHandle | null;
  timers?: IntervalTimers;
  redrawMs?: number;
}

export interface VrHud {
  /** an immersive session runs (with this contract) or none does */
  session(api: StashXRLike | null): void;
  /** redraws now (outside the timer) */
  redraw(): void;
  dispose(): void;
}

const GLOBAL_INTERVALS: IntervalTimers = {
  setInterval: (fn, ms) => globalThis.setInterval(fn, ms),
  clearInterval: (h) => globalThis.clearInterval(h as ReturnType<typeof setInterval>),
};

export function createVrHud(deps: VrHudDeps): VrHud {
  const timers = deps.timers ?? GLOBAL_INTERVALS;
  const canvases: Partial<Record<HudMode, CanvasHandle | null>> = {};
  let api: StashXRLike | null = null;
  let interval: unknown;
  let handle: XRHudHandle | undefined;
  let mode: HudMode = "none";
  let painted = "";
  let model: HudModel | undefined;
  /** the session's: stash-webxr's console colors where it gives them */
  let colors: HudColors = DEFAULT_HUD_COLORS;

  const canvasFor = (m: HudModel): CanvasHandle | null => {
    if (!(m.mode in canvases)) canvases[m.mode] = deps.makeCanvas(m.width, m.height);
    return canvases[m.mode] ?? null;
  };

  function drop(): void {
    const h = handle;
    handle = undefined;
    mode = "none";
    painted = "";
    if (!h) return;
    try {
      h.remove();
    } catch (err) {
      console.warn("[toysync] removing the VR panel failed", err);
    }
  }

  function redraw(): void {
    const a = api;
    if (!a || typeof a.hud !== "function") return;
    let m: HudModel;
    try {
      m = hudModel(deps.state());
    } catch (err) {
      console.error("[toysync] VR panel layout failed", err);
      return;
    }
    model = m;
    if (m.mode !== mode) {
      drop();
      if (m.mode === "none") return;
      const c = canvasFor(m);
      if (!c) return;
      try {
        const h = a.hud(c.canvas, { placement: "below", widthM: HUD_WIDTH_M });
        handle = h;
        mode = m.mode;
        h.onSelect((x, y) => {
          if (h !== handle || !model) return;
          if (hudHit(model.widgets, x, y) === "stop") {
            deps.stop();
            redraw();
          }
        });
      } catch (err) {
        console.warn("[toysync] the VR panel could not be added", err);
        return;
      }
    }
    const key = JSON.stringify(m);
    if (key === painted || !handle) return;
    const c = canvasFor(m);
    if (!c) return;
    paintHud(c.ctx, m, colors);
    painted = key;
    try {
      handle.update();
    } catch (err) {
      console.warn("[toysync] updating the VR panel failed", err);
    }
  }

  function session(next: StashXRLike | null): void {
    if (next === api) return;
    drop();
    if (interval !== undefined) {
      timers.clearInterval(interval);
      interval = undefined;
    }
    api = next;
    colors = DEFAULT_HUD_COLORS;
    if (!next || typeof next.hud !== "function") return;
    if (typeof next.palette === "function") {
      try {
        colors = hudColors(next.palette());
      } catch (err) {
        console.warn("[toysync] reading the VR palette failed", err);
      }
    }
    redraw();
    interval = timers.setInterval(redraw, deps.redrawMs ?? REDRAW_MS);
  }

  return {
    session,
    redraw,
    dispose: () => session(null),
  };
}

/** a real canvas (only called in the browser, inside a session) */
export function domCanvas(width: number, height: number): CanvasHandle | null {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  return ctx ? { canvas, ctx: ctx as unknown as CanvasLike } : null;
}
