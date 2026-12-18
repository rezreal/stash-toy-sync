// Entry of plugin/vendor/shockspot3d.js (build.mjs): puts the 3D view on
// window for loader.ts, under one name.
import { createShockspotView } from "./scene.ts";

(globalThis as Record<string, unknown>).ToySyncShockspot3D = { createShockspotView };
