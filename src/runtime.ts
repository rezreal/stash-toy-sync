// The page-wide objects: the settings, the devices (one per device instance:
// by default one per registered driver), one gain combiner, one sync engine,
// the playback clock, the open scene's mapping and the binder that applies
// it. They outlive scene changes
// (stash keeps the scene player mounted across scenes) and are shared with
// the hook contract, the scene tab, the navbar menu and the pages.
import { createDeviceManager, type DeviceManager } from "./devices/manager.ts";
import { createEdgingController, SENSOR_STALE_MS, type EdgingController } from "./edging/controller.ts";
import { knockOnEdge } from "./edging/knock.ts";
import { createRecorder, type Recorder, type RecordingSettings } from "./edging/recording.ts";
import { edgingInScene } from "./edging/scene.ts";
import type { DriverBaseContext } from "./devices/registry.ts";
import type { LovenseToy } from "./lovense/toy.ts";
import { createSceneBinder, type SceneBinder } from "./mapping/binder.ts";
import { SCENE_FIELD } from "./mapping/sceneMap.ts";
import { createSceneMapStore, type SceneMapStore } from "./mapping/store.ts";
import { createVideoClock, type VideoClock } from "./player/clock.ts";
import { createPlaybackHost, type PlaybackHost } from "./player/host.ts";
import { createPlaybackRateControl } from "./player/rate.ts";
import { saveSceneCustomField } from "./stash/sceneFields.ts";
import { createSyncEngine, type SyncEngine } from "./sync/engine.ts";
import { createGainCombiner, type GainCombiner } from "./sync/gain.ts";
import { createNudgeLimiter, type NudgeLimiter } from "./sync/nudge.ts";
import { createSceneTracker, type SceneTracker } from "./sync/scene.ts";
import { createSettingsStore, type Settings, type SettingsStore } from "./sync/settings.ts";
import { defaultNow, GLOBAL_TIMERS } from "./util/timers.ts";

export interface Runtime {
  settings: SettingsStore;
  manager: DeviceManager;
  gains: GainCombiner;
  engine: SyncEngine;
  /** holds the output at the edge from a pressure sensor's readings (src/edging/controller.ts) */
  edging: EdgingController;
  /** records the sensor's readings and what edging did, for a download (src/edging/recording.ts) */
  recorder: Recorder;
  /** the edging settings a recording notes */
  recordingSettings(): RecordingSettings;
  /** the nudge limits of the hook contract (cooldown, per minute, scene open) */
  nudges: NudgeLimiter;
  /** the scene open in the player, and the last one */
  scene: SceneTracker;
  /** stash's scene player as a PlaybackClock (self-timed drivers read it) */
  clock: VideoClock;
  /** the open scene's mapping: saved and working copy (the scene tab edits it) */
  sceneMaps: SceneMapStore;
  /** applies the open scene's script and mapping to the engine and the devices */
  binder: SceneBinder;
  /** which video the devices follow: the scene page's player, or an external one (VR) that wins while it plays */
  host: PlaybackHost;
  /** applies new settings everywhere (engine, drivers); a no-op when nothing changed */
  setSettings(s: Settings): void;
  /** the first Lovense instance, when registered (legacy status and the deprecated window.stashLovense) */
  lovense(): LovenseToy | undefined;
}

/** the name of edging's factor among the gain sources */
export const EDGING_GAIN_SOURCE = "toysync.edging";

let runtime: Runtime | undefined;

export function getRuntime(): Runtime {
  if (runtime) return runtime;
  const settings = createSettingsStore();
  const context: DriverBaseContext = {
    settings: () => settings.get(),
    onSettings: (cb) => settings.onChange(cb),
    timers: GLOBAL_TIMERS,
    now: defaultNow,
  };
  const manager = createDeviceManager({ context });
  const gains = createGainCombiner();
  const engine = createSyncEngine({ output: { drive: (f, perKind) => manager.driveAll(f, perKind) }, gain: () => gains.gain() });
  const nudges = createNudgeLimiter(defaultNow);
  const scene = createSceneTracker();
  // the clock (and edging's rate control below) follow the playback host's active video
  let host: PlaybackHost | undefined;
  const clock = createVideoClock({ root: () => host?.root() ?? null, getters: () => host?.getters() ?? [], latencyMs: () => settings.get().latencyMs });
  const sceneMaps = createSceneMapStore({ saveField: (id, value) => saveSceneCustomField(id, SCENE_FIELD, value) });
  const binder = createSceneBinder({ manager, engine, store: sceneMaps, settings, clock, gain: () => gains.gain() });
  host = createPlaybackHost({ sceneMaps, binder, scene, engine, clock });
  // the open scene's edging overrides (its toysync_map), if it has any
  const sceneEdging = () => {
    const st = sceneMaps.state();
    const open = scene.open();
    return st && open && st.sceneId === open.id ? st.edit.edging : undefined;
  };
  // edging works only in an edging scene: tagged with the edging tag, or switched on in its mapping
  const edgingScene = () => {
    const open = scene.open();
    return edgingInScene({ open: !!open, tags: open?.tags, tag: settings.get().edgingTag, override: sceneEdging()?.enabled });
  };
  const playbackRate = createPlaybackRateControl({
    root: () => host?.root() ?? null,
    getters: () => host?.getters() ?? [],
  });
  // Edging: the sensor's readings in; its factor out as a gain source of its
  // own, and a hold for the devices the gain doesn't reach (self-timed ones).
  const edging = createEdgingController({
    now: defaultNow,
    timers: GLOBAL_TIMERS,
    settings: () => {
      const s = settings.get();
      return {
        active: edgingScene().active,
        threshold: s.edgingDensity,
        windowMs: s.edgingWindowSec * 1000,
        cooldownMs: s.edgingCooldownSec * 1000,
        rampMs: s.edgingRampSec * 1000,
        nudgeShare: s.edgingNudgePercent / 100,
        slowest: sceneEdging()?.slowest ?? s.edgingSlowest,
      };
    },
    playing: () => clock.playing(),
    setGain: (g) => gains.set(EDGING_GAIN_SOURCE, g),
    setHeld: (held) => manager.setHeld(held),
    setRate: (r) => playbackRate.set(r),
  });
  // one sensor feeds it: the first that reports, until it has been silent for a while
  let sensor: string | undefined;
  let sensorAt = -Infinity;
  manager.onReading((e) => {
    if (sensor !== e.instanceId && e.at - sensorAt <= SENSOR_STALE_MS) return;
    sensor = e.instanceId;
    sensorAt = e.at;
    edging.reading(e.pressure, e.at);
    if (recorder.active()) recorder.reading(e.pressure, e.at, edging.status().density);
  });
  // a recording follows the sensor and edging (nothing is recorded until it is started)
  const recorder = createRecorder();
  const recordingSettings = (): RecordingSettings => {
    const s = settings.get();
    return {
      density: s.edgingDensity,
      windowSec: s.edgingWindowSec,
      cooldownSec: s.edgingCooldownSec,
      rampSec: s.edgingRampSec,
      nudgePercent: s.edgingNudgePercent,
      slowest: sceneEdging()?.slowest ?? s.edgingSlowest,
    };
  };
  edging.onContraction((c) => recorder.contraction(c.at, c.height));
  edging.onEdge((e) => recorder.event("edge", e.at, { density: e.density, edges: e.edges }));
  edging.onApproach((e) => recorder.event("approach", e.at, { density: e.density }));
  edging.onOrgasm((e) => recorder.event("orgasm", e.at, { allowed: e.allowed, rhythmic: e.rhythmic }));
  let recordedPhase: string | undefined;
  edging.onChange((st) => {
    if (!recorder.active() || st.phase === recordedPhase) return;
    recordedPhase = st.phase;
    recorder.event("phase", defaultNow(), { phase: st.phase, gain: st.gain, rate: st.rate });
  });
  // getting close while release is denied gets a nudge (within the nudge limits)
  knockOnEdge({ edging, share: () => settings.get().edgingNudgePercent / 100, nudges, nudgeAll: () => manager.nudgeAll(), sceneOpen: () => scene.open() !== undefined });
  edging.refresh();
  // a scene's own edging overrides apply as soon as they are edited, and when another scene opens
  sceneMaps.onChange(() => edging.refresh());
  scene.onChange(() => edging.refresh());
  settings.onChange((s) => {
    edging.refresh();
    engine.setSettings(s);
    // the open scene's mapping view follows the axisMap setting
    host?.refresh();
    nudges.setLimits({ cooldownMs: s.nudgeCooldownSec * 1000, perMinute: s.nudgesPerMinute });
  });
  // a new gain applies right away (the drivers still rate-limit)
  gains.onChange(() => engine.refresh());
  runtime = {
    settings,
    manager,
    gains,
    engine,
    edging,
    recorder,
    recordingSettings,
    nudges,
    scene,
    clock,
    sceneMaps,
    binder,
    host,
    setSettings: (s) => settings.set(s),
    lovense: () => manager.device("lovense") as LovenseToy | undefined,
  };
  return runtime;
}
