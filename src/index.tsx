// Plugin entry: the drivers, the scene player patch, the scene page's
// Interactive tab, the navbar device menu, the pages, the hook contract for
// other plugins, and a best-effort stop when the page goes away.
// Drivers register themselves with the device registry on import
// (registerDriver in src/devices/registry.ts), before the runtime is made.
import "./lovense/register.ts";
import "./coyote/register.ts";
import "./tcode/register.ts";
import "./piupiu/register.ts";
import "./civet/register.ts";
import "./blevibe/register.ts";
import "./blestroker/register.ts";
import "./intiface/register.ts";
import { installHook } from "./hook.ts";
import { registerNavMenu } from "./nav/patch.tsx";
import { registerSceneTab } from "./scene/patch.tsx";
import { registerPages } from "./pages/register.tsx";
import { registerScenePlayerPatch } from "./player/patch.tsx";
import { getRuntime } from "./runtime.ts";

const rt = getRuntime();
const lovense = rt.lovense();
installHook(window, {
  manager: rt.manager,
  engine: rt.engine,
  gains: rt.gains,
  edging: rt.edging,
  nudges: rt.nudges,
  sceneOpen: () => rt.scene.open() !== undefined,
  legacy: lovense && {
    status: () => lovense.legacyStatus(),
    onStatus: (cb) => lovense.onLegacyStatus(cb),
    connect: () => void rt.manager.connect("lovense"),
  },
});
registerScenePlayerPatch();
registerSceneTab();
registerNavMenu();
registerPages();

// tab closed or navigated away: stop the toy (best effort, the page may be gone before the write)
const stopOnUnload = () => {
  rt.engine.stop();
  rt.manager.stopAll();
};
window.addEventListener("pagehide", stopOnUnload);
window.addEventListener("beforeunload", stopOnUnload);
