// Registers one driver per Bluetooth vibrator family of protocols.ts
// (imported for its side effect by src/index.tsx).
import { registerDriver } from "../devices/registry.ts";
import { BLE_VIBE_PROTOCOLS } from "./protocols.ts";
import { createBleVibeToy } from "./toy.ts";

for (const p of BLE_VIBE_PROTOCOLS) {
  registerDriver(p.kind, (ctx) => createBleVibeToy(p, ctx), { label: p.label, description: p.description });
}
