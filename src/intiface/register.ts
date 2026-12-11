// Registers the two Intiface drivers (imported for its side effect by src/index.tsx).
import { registerDriver } from "../devices/registry.ts";
import { createIntifaceStroker, createIntifaceVibe, INTIFACE_STROKER, INTIFACE_VIBE } from "./device.ts";

registerDriver(INTIFACE_VIBE.kind, (ctx) => createIntifaceVibe(ctx), {
  label: INTIFACE_VIBE.label,
  description: "Any vibrator Intiface Central supports, through its local server",
});
registerDriver(INTIFACE_STROKER.kind, (ctx) => createIntifaceStroker(ctx), {
  label: INTIFACE_STROKER.label,
  description: "Any stroker Intiface Central supports (position commands), through its local server",
});
