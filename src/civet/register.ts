// Registers the DG-Lab Civet edging sensor driver (imported for its side effect by src/index.tsx).
import { registerDriver } from "../devices/registry.ts";
import { createCivetDevice } from "./device.ts";
import { CivetPanel } from "./Panel.tsx";

registerDriver("civet", (ctx) => createCivetDevice(ctx, { settingsPanel: CivetPanel }), {
  label: "DG-Lab Civet",
  description: "Edging sensor: reads pressure, outputs nothing",
});
