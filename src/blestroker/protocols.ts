// Bluetooth LE strokers as data: names, services and command characteristic
// (src/ble/protocol.ts) plus the bytes for one move: "go to position `to`
// within `ms`", from the last target `from` (positions 0..1, 0 = bottom).
// Pure and DOM-free; the device that times the moves is device.ts.
//
// Sources: community protocol notes (buttplug.io) and how XToys
// (xtoys.app) drives the same strokers over Web Bluetooth, including its
// speed formulas (these toys take a speed, not a duration) and its spacing
// between moves. None of this was tested on every model.
import { bytes, one, pick, short, type BleProtocolBase, type BleWrite, type Variant } from "../ble/protocol.ts";

export type BleStrokerKind = "kiiroo-stroker" | "handy" | "vorze-piston" | "serveu";

export interface BleStrokerProtocol<V extends Variant = Variant> extends BleProtocolBase<V> {
  kind: BleStrokerKind;
  /** the writes for one move; empty when there is nothing to do */
  move(to: number, ms: number, from: number, v: V): BleWrite[];
  /** the fewest ms between two moves (the toy can't take them faster) */
  minIntervalMs: number;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : Number.isFinite(v) ? v : 0);

// --- Kiiroo (Keon, Onyx+, Onyx 2, Titan, Launch, Rocketman) ------------------------------

type KiirooVariant = Variant & { proto: "2.1" | "2.0"; init: boolean };

/**
 * Kiiroo speed 0..99 for a move of `distance` (0..99) in `seconds`:
 * floor(250 × (ms × 90 / distance)^-1.05 × 99), capped at 99.
 */
export function kiirooSpeed(distance: number, seconds: number): number {
  if (distance <= 0) return 0;
  const i = (Math.max(seconds, 0.001) * 1000 * 90) / Math.min(distance, 100);
  return Math.min(99, Math.floor(250 * Math.pow(i, -1.05) * 99));
}

const KIIROO_TABLE: readonly [readonly string[], KiirooVariant][] = [
  [["Onyx2", "Launch"], { proto: "2.0", init: true }],
  [["Titan1.1"], { proto: "2.1", init: false }],
];

const KIIROO_MODE = "88f80583-0000-01e6-aace-0002a5d5c51b";

export const KIIROO_STROKER: BleStrokerProtocol<KiirooVariant> = {
  kind: "kiiroo-stroker",
  label: "Kiiroo stroker",
  description: "Stroker over Web Bluetooth (Keon, Onyx+, Onyx 2, Titan, Launch)",
  names: ["KEON", "Keon R2", "KEON2", "KEON WIFI", "Keon Wifi", "Onyx+", "Onyx2.1", "Onyx2", "Launch", "We-Vibe Rocketman", "Rey", "Titan1.1"],
  services: [
    short("1900"),
    "a0d70001-4c16-4ba7-977a-d394920e13a3",
    "49535343-fe7d-4ae5-8fa9-9fafd205e455",
    "88f80580-0000-01e6-aace-0002a5d5c51b",
    "f60402a6-0293-4bdb-9f20-6758133f7090",
    short("1400"),
  ],
  tx: [
    short("1902"),
    "a0d70002-4c16-4ba7-977a-d394920e13a3",
    "49535343-8841-43f4-a8d4-ecbe34729bb3",
    "88f80581-0000-01e6-aace-0002a5d5c51b",
    "02962ac9-e86f-4094-989d-231d69995fc2",
    short("1801"),
  ],
  variant: (name) => pick(KIIROO_TABLE, name, { proto: "2.1", init: true }),
  init(v) {
    if (!v.init) return [];
    // 2.0 switches to position mode on its mode characteristic; 2.1 wakes with two quick moves (bottom)
    if (v.proto === "2.0") return [{ bytes: bytes(0), char: KIIROO_MODE }];
    return [{ bytes: bytes(3, 0, 99, 25) }, { bytes: bytes(3, 0, 99, 0) }];
  },
  move(to, ms, from, v) {
    const pos = Math.round(clamp01(to) * 99);
    const dist = Math.abs(pos - Math.round(clamp01(from) * 99));
    if (dist === 0) return [];
    let speed = kiirooSpeed(dist, ms / 1000);
    if (v.proto === "2.1") return one(bytes(3, 0, Math.max(6, speed), pos));
    speed = Math.max(1, speed);
    return one(bytes(pos, speed));
  },
  minIntervalMs: 250,
};

// --- The Handy (Bluetooth, firmware 3 and later) ----------------------------------------------

/** protobuf varint */
function varint(n: number): number[] {
  const out: number[] = [];
  let v = Math.max(0, Math.floor(n));
  while (v > 0x7f) {
    out.push((v & 0x7f) | 0x80);
    v = Math.floor(v / 128);
  }
  out.push(v);
  return out;
}
const field = (no: number, wire: number) => varint(no * 8 + wire);
const lenField = (no: number, body: number[]) => [...field(no, 2), ...varint(body.length), ...body];

/**
 * The Handy's "handyplug" protobuf: Payload { Messages: [ Message { LinearCmd
 * (403) { Id, DeviceIndex 0, Vectors: [ { Index 0, Duration ms, Position 0..1 (double) } ] } } ] }.
 */
export function handyLinearCmd(position: number, durationMs: number, id = 2): Uint8Array<ArrayBuffer> {
  const dbl = new Uint8Array(new Float64Array([clamp01(position)]).buffer);
  const vector = [...field(1, 0), 0, ...field(2, 0), ...varint(durationMs), ...field(3, 1), ...dbl];
  const linear = [...field(1, 0), ...varint(id), ...field(2, 0), 0, ...lenField(3, vector)];
  const message = lenField(403, linear);
  return Uint8Array.from(lenField(1, message));
}

export const HANDY: BleStrokerProtocol = {
  kind: "handy",
  label: "The Handy",
  description: "Stroker over Web Bluetooth (firmware 3 or later; not its Wi-Fi API)",
  names: ["The Handy"],
  services: ["1775244d-6b43-439b-877c-060f2d9bed07"],
  tx: ["1775ff55-6b43-439b-877c-060f2d9bed07"],
  variant: () => ({}),
  move(to, ms, from) {
    if (Math.round(clamp01(to) * 100) === Math.round(clamp01(from) * 100)) return [];
    return one(handyLinearCmd(to, Math.max(1, Math.round(ms))));
  },
  minIntervalMs: 250,
};

// --- Vorze Piston ------------------------------------------------------------------------------

/** Vorze speed 0..100 for `distance` (0..100) in `seconds`: floor((ms × 200 / (2 × distance) / 6658)^-1.21) */
export function vorzeSpeed(distance: number, seconds: number): number {
  if (distance <= 0) return 0;
  const d = Math.min(distance, 100) * 2;
  const i = (Math.max(seconds, 0.001) * 1000 * 200) / d;
  const s = Math.floor(Math.pow(i / 6658, -1.21));
  return s > 100 ? 100 : s < 0 ? 0 : s;
}

export const VORZE_PISTON: BleStrokerProtocol = {
  kind: "vorze-piston",
  label: "Vorze Piston",
  description: "Stroker over Web Bluetooth (A10 Piston SA)",
  names: ["VorzePiston"],
  services: ["40ee1111-63ec-4b7f-8ce7-712efd55b90e"],
  tx: ["40ee2222-63ec-4b7f-8ce7-712efd55b90e"],
  variant: () => ({}),
  move(to, ms, from) {
    const pos = Math.round(clamp01(to) * 100);
    const dist = Math.abs(pos - Math.round(clamp01(from) * 100));
    if (dist === 0) return [];
    return one(bytes(3, pos * 2, Math.max(1, vorzeSpeed(dist, ms / 1000))));
  },
  minIntervalMs: 100,
};

// --- ServeU ------------------------------------------------------------------------------------

/** ServeU speed byte for `distance` (0..100) in `seconds`, after XToys' mapping of units per second */
export function serveuSpeed(distance: number, seconds: number): number {
  if (distance <= 0) return 0;
  const u = Math.min(500, distance / Math.max(seconds, 0.001));
  return Math.floor(u < 50 ? u / 2 : (u - 50) / 4 + 25);
}

export const SERVEU: BleStrokerProtocol = {
  kind: "serveu",
  label: "ServeU",
  description: "Stroker over Web Bluetooth",
  names: ["ServeU"],
  services: ["31bb1111-33e3-4f3c-a7fb-104288e7cb77"],
  tx: ["31bb2222-33e3-4f3c-a7fb-104288e7cb77"],
  variant: () => ({ response: false }),
  move(to, ms, from) {
    const pos = Math.round(clamp01(to) * 100);
    const dist = Math.abs(pos - Math.round(clamp01(from) * 100));
    if (dist === 0) return [];
    return one(bytes(1, pos, Math.max(1, serveuSpeed(dist, ms / 1000))));
  },
  minIntervalMs: 100,
};

/** every stroker family, in the order the devices page lists them */
export const BLE_STROKER_PROTOCOLS: readonly BleStrokerProtocol<any>[] = [KIIROO_STROKER, HANDY, VORZE_PISTON, SERVEU];
