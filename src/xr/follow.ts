// Follows stash-webxr's window.stashXR, if it is there: whether an immersive
// session runs (for the HUD) and which scene its in-VR player plays (for the
// external binding). Feature detected: window.stashXR now, else the
// "stashxr:ready" event; onSession and onPlayback each only when present.
// Without them nothing is ever reported, so Toy Sync works as before.
//
// Only `source: "library"` is followed: in focus mode ("page") stash-webxr
// shows the scene page's own <video>, which the page binding already drives.
//
// Safety: the session ending, playback ending and the contract going away
// (window.stashXR no longer the object subscribed to, checked every
// CHECK_MS) all report null, so the devices stop.
import type { IntervalTimers } from "../player/host.ts";
import { STASHXR_READY_EVENT, type StashXRLike, type XRPlaybackInfo } from "./contract.ts";

export interface LibraryPlayback {
  sceneId: string;
  video: HTMLVideoElement;
}

export interface FollowHandlers {
  /** the in-VR player plays this scene on this element; null: nothing Toy Sync follows */
  playback(p: LibraryPlayback | null): void;
  /** an immersive session runs (the api, for hud()), or none / the contract went (null) */
  session(api: StashXRLike | null): void;
}

export interface FollowWindow {
  stashXR?: unknown;
  addEventListener(type: string, cb: (e: Event) => void): void;
  removeEventListener(type: string, cb: (e: Event) => void): void;
}

export const CHECK_MS = 1000;

const GLOBAL_INTERVALS: IntervalTimers = {
  setInterval: (fn, ms) => globalThis.setInterval(fn, ms),
  clearInterval: (h) => globalThis.clearInterval(h as ReturnType<typeof setInterval>),
};

const isApi = (v: unknown): v is StashXRLike => typeof v === "object" && v !== null;

/** the library playback in a stashXR report, or null for anything else */
export function libraryPlayback(p: XRPlaybackInfo | null | undefined): LibraryPlayback | null {
  if (!p || typeof p !== "object" || p.source !== "library") return null;
  const id = typeof p.sceneId === "string" || typeof p.sceneId === "number" ? String(p.sceneId) : "";
  if (!id || !p.video || typeof p.video !== "object") return null;
  return { sceneId: id, video: p.video };
}

export function followStashXR(win: FollowWindow, h: FollowHandlers, opts: { timers?: IntervalTimers; checkMs?: number } = {}): () => void {
  const timers = opts.timers ?? GLOBAL_INTERVALS;
  let api: StashXRLike | undefined;
  let offs: (() => void)[] = [];
  let interval: unknown;
  let playing: LibraryPlayback | null = null;
  let inSession: StashXRLike | null = null;
  let stopped = false;

  const safe = (what: string, fn: () => void) => {
    try {
      fn();
    } catch (err) {
      console.error(`[toysync] stashXR ${what} failed`, err);
    }
  };

  function setPlayback(p: LibraryPlayback | null): void {
    if (p === playing || (p && playing && p.sceneId === playing.sceneId && p.video === playing.video)) return;
    playing = p;
    safe("playback", () => h.playback(p));
  }

  function setSession(s: StashXRLike | null): void {
    if (s === inSession) return;
    // playback never outlives the session
    if (!s) setPlayback(null);
    inSession = s;
    safe("session", () => h.session(s));
  }

  function detach(): void {
    if (!api) return;
    for (const off of offs) safe("unsubscribe", off);
    offs = [];
    api = undefined;
    if (interval !== undefined) {
      timers.clearInterval(interval);
      interval = undefined;
    }
    setPlayback(null);
    setSession(null);
  }

  function attach(candidate: unknown): void {
    if (stopped || api || !isApi(candidate)) return;
    const a = candidate;
    api = a;
    if (typeof a.onSession === "function") {
      safe("onSession", () => {
        offs.push(a.onSession!((s) => api === a && setSession(s ? a : null)));
      });
    }
    if (typeof a.onPlayback === "function") {
      safe("onPlayback", () => {
        offs.push(a.onPlayback!((p) => api === a && setPlayback(libraryPlayback(p))));
      });
    }
    interval = timers.setInterval(check, opts.checkMs ?? CHECK_MS);
  }

  /** the contract went away or was replaced: everything stops, then a new one is followed */
  function check(): void {
    if (api && win.stashXR !== api) {
      detach();
      attach(win.stashXR);
    }
  }

  const onReady = (e: Event) => {
    const detail = (e as CustomEvent).detail;
    const candidate = isApi(detail) ? detail : win.stashXR;
    if (api && candidate !== api) detach();
    attach(candidate);
  };

  win.addEventListener(STASHXR_READY_EVENT, onReady);
  attach(win.stashXR);

  return () => {
    stopped = true;
    win.removeEventListener(STASHXR_READY_EVENT, onReady);
    detach();
  };
}
