// Which video the devices follow, and the scene that goes with it. Two
// bindings can exist at once:
//
// - "page": stash's scene page player (ToySyncSlot under ScenePlayer),
// - "external": a scene another plugin plays on a <video> of its own (the
//   in-VR player of stash-webxr, src/xr/external.ts).
//
// The external one wins while it exists; the page one takes over again when
// it goes. The active binding is applied here, in one place: its scene's
// stored mapping (scene map store), its script (binder: engine and self-timed
// devices), the open scene (nudges, edging, the devices page), the engine
// ticked every TICK_MS from its video, and its media events on the playback
// clock. The clock and edging's rate control read root() / getters(), so
// they follow the same video.
//
// Safety: whenever the active video changes or goes, the engine stops first
// (explicit 0, held a little), and self-timed devices get a seek so they
// resync to the new clock. No binding: nothing is ticked, no scene is open.
//
// No DOM and no React: the sources bring their own root and media events.
import type { SceneBinder } from "../mapping/binder.ts";
import type { SceneMapStore } from "../mapping/store.ts";
import type { Funscript } from "../funscript/parse.ts";
import type { PlaybackState, SyncEngine } from "../sync/engine.ts";
import type { SceneTracker, ScriptState } from "../sync/scene.ts";
import type { VideoClock } from "./clock.ts";
import { mediaEventToPlayback } from "./clock.ts";
import { readPlayback as defaultReadPlayback, type PlayerGetters, type RootLike } from "./playback.ts";

export const TICK_MS = 50;

/** the scene a binding plays, as far as it is known */
export interface SceneSpec {
  sceneId: string;
  interactive: boolean;
  title?: string;
  /** tag names and aliases (for the edging tag) */
  tags?: string[];
  /** the scene's custom fields (toysync_map, tcode_map) */
  fields?: Readonly<Record<string, unknown>> | null;
  /** fileKeyOf the scene's first file (TCode Player's legacy per-file maps) */
  fileKey?: string;
  scriptState: ScriptState;
  /** the funscript, once scriptState is "ready" */
  script?: Funscript;
}

/** where a binding's video is; keep the same object for the binding's life (a new one counts as a new video) */
export interface VideoSource {
  /** the player root, or the <video> itself; read on every tick */
  root(): RootLike | null;
  /** extra ways to find root's video.js player */
  getters: PlayerGetters;
  /** the video's media events by type (play, pause, seeking, …); returns unsubscribe */
  onMedia(cb: (type: string) => void): () => void;
}

export interface Binding {
  /** undefined: a player without a scene (the page slot before its scene is known) */
  scene?: SceneSpec;
  source: VideoSource;
}

export type BindingKind = "page" | "external";

export interface PlaybackHost {
  /** a binding came, changed (same source = same video) or went (undefined) */
  set(kind: BindingKind, binding: Binding | undefined): void;
  /** which binding the devices follow */
  active(): BindingKind | undefined;
  /** the active video's root (null without one) */
  root(): RootLike | null;
  getters(): PlayerGetters;
  /** the active binding's scene */
  scene(): SceneSpec | undefined;
  /** applies the active binding again (the settings changed: the open scene's mapping view) */
  refresh(): void;
  /** the active binding or its scene changed */
  onChange(cb: () => void): () => void;
  dispose(): void;
}

export interface IntervalTimers {
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

export interface PlaybackHostDeps {
  sceneMaps: Pick<SceneMapStore, "bind" | "unbind">;
  binder: Pick<SceneBinder, "setScene">;
  scene: Pick<SceneTracker, "set">;
  engine: Pick<SyncEngine, "tick" | "stop" | "mapping">;
  clock: Pick<VideoClock, "notify">;
  /** default: playback.ts readPlayback */
  readPlayback?: (root: RootLike | null, getters: PlayerGetters) => PlaybackState;
  /** default: the global setInterval */
  timers?: IntervalTimers;
  tickMs?: number;
}

const GLOBAL_INTERVALS: IntervalTimers = {
  setInterval: (fn, ms) => globalThis.setInterval(fn, ms),
  clearInterval: (h) => globalThis.clearInterval(h as ReturnType<typeof setInterval>),
};

export function createPlaybackHost(deps: PlaybackHostDeps): PlaybackHost {
  const read = deps.readPlayback ?? defaultReadPlayback;
  const timers = deps.timers ?? GLOBAL_INTERVALS;
  const tickMs = deps.tickMs ?? TICK_MS;
  const bindings: Partial<Record<BindingKind, Binding>> = {};
  let kind: BindingKind | undefined;
  let source: VideoSource | undefined;
  let offMedia: (() => void) | undefined;
  let interval: unknown;
  /** the scene map bound: its scene id and what it was bound with */
  let mapScene: string | undefined;
  let mapKey = "";
  let changeKey = "";
  /** what the binder was given last (null = nothing yet) */
  let boundScene: string | undefined | null = null;
  let boundScript: Funscript | undefined;
  const listeners = new Set<() => void>();

  const tick = () => {
    const s = source;
    if (!s) return;
    try {
      deps.engine.tick(read(s.root(), s.getters));
    } catch (err) {
      console.error("[toysync] tick failed", err);
    }
  };

  const onMedia = (type: string) => {
    // react to pause / end / seek right away, not on the next tick (timers run slower in background tabs)
    tick();
    const ev = mediaEventToPlayback(type);
    if (ev) deps.clock.notify(ev);
  };

  function switchSource(next: VideoSource | undefined): void {
    if (next === source) return;
    if (source) {
      offMedia?.();
      offMedia = undefined;
      // the old video is no longer followed: every device stops
      deps.engine.stop();
    }
    source = next;
    if (next) {
      offMedia = next.onMedia(onMedia);
      if (interval === undefined) interval = timers.setInterval(tick, tickMs);
    } else if (interval !== undefined) {
      timers.clearInterval(interval);
      interval = undefined;
    }
  }

  function applyScene(spec: SceneSpec | undefined): void {
    // the stored mapping (toysync_map, else a migrated tcode_map); the store keeps the working copy for the same values
    const sceneId = spec?.sceneId;
    if (mapScene !== undefined && mapScene !== sceneId) {
      deps.sceneMaps.unbind(mapScene);
      mapScene = undefined;
      mapKey = "";
    }
    if (spec) {
      const key = JSON.stringify([spec.sceneId, spec.fields ?? null, spec.fileKey ?? null]);
      if (key !== mapKey) {
        mapKey = key;
        mapScene = spec.sceneId;
        deps.sceneMaps.bind(spec.sceneId, spec.fields ?? undefined, spec.fileKey);
      }
    }
    // the script and the mapping go to the engine and the devices (self-timed ones get their program)
    const script = spec && spec.scriptState === "ready" ? spec.script : undefined;
    if (boundScene !== sceneId || boundScript !== script) {
      boundScene = sceneId;
      boundScript = script;
      deps.binder.setScene(spec ? { sceneId: spec.sceneId, script } : undefined);
    }
    // the open scene: nudges need one, edging reads its tags, the devices page shows its mapping
    if (!spec) {
      deps.scene.set(undefined);
      return;
    }
    const mapping = deps.engine.mapping();
    deps.scene.set({
      id: spec.sceneId,
      interactive: spec.interactive,
      scriptState: spec.interactive ? spec.scriptState : "none",
      ...(spec.title ? { title: spec.title } : {}),
      ...(spec.tags && spec.tags.length > 0 ? { tags: spec.tags } : {}),
      ...(mapping ? { mapping } : {}),
    });
  }

  function apply(): void {
    const nextKind: BindingKind | undefined = bindings.external ? "external" : bindings.page ? "page" : undefined;
    const b = nextKind ? bindings[nextKind] : undefined;
    const hadSource = source !== undefined;
    const switched = b?.source !== source;
    switchSource(b?.source);
    kind = nextKind;
    applyScene(b?.scene);
    // a new video under the same scene: self-timed devices resync to its clock
    if (switched && b && hadSource) deps.clock.notify("seek");
    tick();
    const k = JSON.stringify([kind ?? null, b?.scene?.sceneId ?? null, b?.scene?.scriptState ?? null, b?.scene?.interactive ?? null]);
    if (k === changeKey && !switched) return;
    changeKey = k;
    for (const cb of [...listeners]) {
      try {
        cb();
      } catch (err) {
        console.error("[toysync] playback host listener failed", err);
      }
    }
  }

  return {
    set(k, binding) {
      if (binding) bindings[k] = { ...binding };
      else delete bindings[k];
      apply();
    },
    active: () => kind,
    root: () => source?.root() ?? null,
    getters: () => source?.getters ?? [],
    refresh: () => apply(),
    scene: () => (kind ? bindings[kind]?.scene : undefined),
    onChange(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    dispose() {
      delete bindings.page;
      delete bindings.external;
      apply();
      listeners.clear();
    },
  };
}
