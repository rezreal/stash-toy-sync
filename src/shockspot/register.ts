// Registers the Shockspot driver (imported for its side effect by src/index.tsx).
import { registerDriver } from "../devices/registry.ts";
import { createShockspot } from "./device.ts";
import { SceneSoftnessPanel, SettingsPanel } from "./Panels.tsx";

registerDriver("shockspot", (ctx) => createShockspot(ctx, { settingsPanel: SettingsPanel, sceneOptionsPanel: SceneSoftnessPanel }), {
  label: "Shockspot",
  description: "Thrusting machine over its USB adapter",
});
