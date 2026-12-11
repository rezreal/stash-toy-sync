// Registers one driver per Bluetooth stroker family of protocols.ts
// (imported for its side effect by src/index.tsx).
import { registerDriver } from "../devices/registry.ts";
import { createBleStroker } from "./device.ts";
import { BLE_STROKER_PROTOCOLS } from "./protocols.ts";

for (const p of BLE_STROKER_PROTOCOLS) {
  registerDriver(p.kind, (ctx) => createBleStroker(p, ctx), { label: p.label, description: p.description });
}
