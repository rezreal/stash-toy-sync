// Toy Sync in VR through stash-webxr, if it is installed (an optional,
// feature-detected consumer of its window.stashXR; nothing here runs
// without it):
//
// - a scene its in-VR player plays ("library" playback) is bound to the
//   devices like the scene page's player (external.ts), and wins over a
//   scene page while it plays (src/player/host.ts),
// - a panel in the headset (hud.ts) while a session runs: devices, edging,
//   messages and Stop.
import { loadFunscript } from "../funscript/load.ts";
import type { Runtime } from "../runtime.ts";
import { readPluginConfig } from "../stash/pluginConfig.ts";
import { fetchScene } from "../stash/scene.ts";
import { parseSettings } from "../sync/settings.ts";
import { PLUGIN_ID } from "../ui/pluginApi.ts";
import { createExternalBinding } from "./external.ts";
import { followStashXR, type FollowWindow } from "./follow.ts";
import { createVrHud, domCanvas } from "./hud.ts";

/** Stop under the player: output 0 everywhere and disconnect, so nothing starts again */
export function stopEverything(rt: Pick<Runtime, "engine" | "manager">): void {
  rt.engine.stop();
  rt.manager.stopAll();
  rt.manager.disconnectAll();
}

export function installVrSupport(win: FollowWindow, rt: Runtime): () => void {
  const external = createExternalBinding({
    host: rt.host,
    loadScene: (id) => fetchScene(id),
    loadScript: (id) => loadFunscript(id),
    loadSettings: async () => rt.setSettings(parseSettings(await readPluginConfig(PLUGIN_ID))),
    resumeAll: () => void rt.manager.resumeAll(),
  });
  const hud = createVrHud({
    state: () => ({ entries: rt.manager.statuses(), edging: rt.edging.status(), gain: rt.gains.gain(), scene: rt.host.scene() }),
    stop: () => stopEverything(rt),
    makeCanvas: domCanvas,
  });
  const stop = followStashXR(win, { playback: (p) => external.follow(p), session: (api) => hud.session(api) });
  return () => {
    stop();
    hud.dispose();
    external.follow(null);
  };
}
