// Registers the Shockspot driver (imported for its side effect by src/index.tsx).
import { registerDriver } from "../devices/registry.ts";
import { createShockspot } from "./device.ts";
import { SceneSoftnessPanel, SettingsPanel } from "./Panels.tsx";
import { ShockspotPreview } from "./Preview.tsx";

registerDriver("shockspot", (ctx) => createShockspot(ctx, { settingsPanel: SettingsPanel, sceneOptionsPanel: SceneSoftnessPanel, preview: ShockspotPreview }), {
  label: "Shockspot",
  description: "Thrusting machine over its USB adapter",
});
