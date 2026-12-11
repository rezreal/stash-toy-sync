// Bluetooth LE vibrator protocols other than Lovense, as data: which names and
// services the browser's picker looks for, which characteristic takes the
// commands, and the bytes for one motor level. Pure and DOM-free; the
// Web Bluetooth link is device.ts, the ToyDevice wrapper toy.ts.
//
// Sources: community protocol notes (buttplug.io's device configuration) and
// how XToys (xtoys.app) drives the same toys over Web Bluetooth. Each family
// has per-model variants picked by the advertised name; a model this file
// doesn't list can't be picked (the picker filters by name). Toys with
// several motors get the first motor only (XToys' one-motor command), so a
// command never addresses a part a model doesn't have.
//
// None of these vendors publish their protocol, and none of this was tested
// on every model: a toy that connects but doesn't move needs its variant
// checked against those sources.

import { bytes, one, pick, short, type BleProtocolBase, type BleWrite, type Variant as BaseVariant } from "../ble/protocol.ts";

export { BATTERY_LEVEL, BATTERY_SERVICE, matchesName, requestOptions, type BleWrite } from "../ble/protocol.ts";

export type BleVibeKind = "wevibe" | "magicmotion" | "kiiroo" | "svakom" | "hismith" | "lovehoney" | "vibratissimo" | "zalo";

export interface Variant extends BaseVariant {
  /** the toy's highest motor level; levels are 0..maxLevel */
  maxLevel: number;
}

export interface BleVibeProtocol<V extends Variant = Variant> extends BleProtocolBase<V> {
  kind: BleVibeKind;
  /** the writes for a motor level 0..v.maxLevel; prev = the level the toy has (undefined: unknown) */
  encode(level: number, v: V, prev: number | undefined): BleWrite[];
  /** the toy stops on its own without a command this often: resend the level (ms) */
  keepAliveMs?: number;
}

// --- We-Vibe ---------------------------------------------------------------------------

type WeVibeVariant = Variant & { proto: "legacy" | "8bit" | "chorus" };

const WEVIBE_TABLE: readonly [readonly string[], WeVibeVariant][] = [
  [["Wand", "Wand 2", "Melt", "Melt 2"], { proto: "8bit", maxLevel: 22 }],
  [["Chorus", "skeena", "Sync 2", "Sync Go", "Sync Lite"], { proto: "chorus", maxLevel: 30 }],
  [["Bond", "Nelson", "Nova2", "Nova_2", "Nova 2", "Sync O", "Rave 2"], { proto: "8bit", maxLevel: 27 }],
  [["Moxie", "Vector"], { proto: "8bit", maxLevel: 12 }],
];

export const WEVIBE: BleVibeProtocol<WeVibeVariant> = {
  kind: "wevibe",
  label: "We-Vibe",
  description: "Vibrator over Web Bluetooth (Sync, Chorus, Nova, Melt, Wand, …)",
  names: [
    "skeena", "Bond", "Nelson", "Moxie", "Wand", "Wand 2", "Chorus", "Nova2", "Nova_2", "Nova 2", "Vector", "Bloom",
    "Classic", "classic", "Ditto", "Gala", "Jive", "Jive 2", "Jive Lite", "Nova", "NOVAV2", "Pivot", "Rave", "Rave 2",
    "Sync", "Sync 2", "Sync Lite", "Verge", "Wish", "Cougar", "4plus", "4 Plus", "4_Plus", "Melt", "Melt 2", "Sync O",
    "Sync Go",
  ],
  services: ["f000bb03-0451-4000-b000-000000000000"],
  variant: (name) => pick(WEVIBE_TABLE, name, { proto: "legacy", maxLevel: 15 }),
  encode(level, v, prev) {
    const on = level > 0;
    switch (v.proto) {
      case "legacy":
        return one(bytes(0x0f, on ? 3 : 0, 0, level, 0, on ? 3 : 0, 0, 0));
      case "8bit":
        return one(bytes(0x0f, on ? 3 : 0, 0, level + 3, 3, on ? 2 : 0, 0, 0));
      case "chorus": {
        const out: BleWrite[] = [];
        // the Chorus generation wakes with an empty "on" first after it was off
        if (on && !prev) out.push({ bytes: bytes(0x0f, 3, 0, 0, 0, 0, 0, 0) });
        out.push({ bytes: bytes(0x0f, on ? 3 : 0, 0, level, 0, on ? 1 : 0, 0, 0) });
        return out;
      }
    }
  },
};

// --- Magic Motion (and its white labels FitCute, Lovelife, G Vibe) ----------------------

type MagicMotionVariant = Variant & { proto: 1 | 2 | 3 | 4 };

const MM_TABLE: readonly [readonly string[], MagicMotionVariant][] = [
  [["Krush"], { proto: 3, maxLevel: 77, response: false }],
  [["funone", "Magic Sundi", "Kegel Coach", "Magic Lotos", "nyx", "umi", "funkegel"], { proto: 4, maxLevel: 100, response: true }],
  [["bobi2"], { proto: 4, maxLevel: 100, response: false }],
  [["Lipstick"], { proto: 2, maxLevel: 100, response: false }],
  [["Eidolon", "Sword", "Solstice X", "curve", "Curve", "CBT001"], { proto: 2, maxLevel: 100, response: true }],
  [["Flamingo", "Flamingo T", "Flamingo Max", "funwand", "Xone"], { proto: 1, maxLevel: 100, response: false }],
];

export const MAGIC_MOTION: BleVibeProtocol<MagicMotionVariant> = {
  kind: "magicmotion",
  label: "Magic Motion",
  description: "Vibrator over Web Bluetooth (also FitCute, Lovelife, G Vibe)",
  names: [
    "Smart Mini Vibe", "Smart Mini Vibe3", "Flamingo", "Flamingo T", "Flamingo Max", "Smart Bean", "Smart Bean3",
    "Magic Bean", "Magic Cell", "Magic Wand", "Fugu", "Fugu2", "Eidolon", "Lipstick", "Sword", "Curve", "curve", "Krush",
    "funone", "Magic Sundi", "Kegel Coach", "Magic Lotos", "nyx", "umi", "funkegel", "bobi2", "Gballs2", "GBalls3",
    "FM-LILAC-101", "Solstice X", "funwand", "Xone", "CBT001",
  ],
  services: ["78667579-7b48-43db-b8c5-7928a6b0a335"],
  tx: ["78667579-a914-49a4-8333-aa3c0cd8fedc"],
  variant: (name) => pick(MM_TABLE, name, { proto: 1, maxLevel: 100, response: true }),
  encode(level, v) {
    switch (v.proto) {
      case 1:
        return one(bytes(0x0b, 0xff, 4, 10, 50, 50, 0, 4, 8, level, 100, 0));
      case 2:
        return one(bytes(0x10, 0xff, 4, 10, 50, 10, 0, 4, 8, level, 100, 0, 4, 8, 0, 100, 1));
      case 3:
        return one(bytes(0x0b, 0xff, 4, 10, 70, 70, 0, 4, 8, level, 100, 0));
      case 4:
        return one(bytes(0x10, 0xff, 4, 10, 50, 50, 0, 4, 8, level, 100, 0, 4, 8, level, 100, 1));
    }
  },
};

// --- Kiiroo / OhMiBod vibrators (FeelConnect) -----------------------------------------------

type KiirooVariant = Variant & { proto: "2.1" | "2.0" | "1.0" };

const KIIROO_TABLE: readonly [readonly string[], KiirooVariant][] = [
  [["Pulse Interactive"], { proto: "2.1", maxLevel: 6 }],
  [["PEARL"], { proto: "1.0", maxLevel: 4 }],
  [["Pearl2", "Fuse", "Virtual Rabbit"], { proto: "2.0", maxLevel: 100 }],
];

export const KIIROO: BleVibeProtocol<KiirooVariant> = {
  kind: "kiiroo",
  label: "Kiiroo / OhMiBod",
  description: "Vibrator over Web Bluetooth (Pearl, Cliona, Fuse, OhMiBod Esca, Nex, Lumen, …)",
  names: [
    "Cliona", "OhMiBod 4.0", "Pearl2.1", "OhMiBod LUMEN", "OhMiBod NEX3", "OhMiBod NEX2", "OhMiBod ESCA", "OhMiBod Foxy",
    "OhMiBod Chill Panty Vibe", "PEARL", "Pearl2", "Fuse", "Fuse1.1", "Virtual Rabbit", "Pulse Interactive", "Titan1.1",
    "OhMiBod Sphinx",
  ],
  services: [
    short("1900"),
    "88f82580-0000-01e6-aace-0002a5d5c51b",
    "49535343-fe7d-4ae5-8fa9-9fafd205e455",
    "a0d70001-4c16-4ba7-977a-d394920e13a3",
  ],
  tx: [
    short("1902"),
    "88f82581-0000-01e6-aace-0002a5d5c51b",
    "49535343-8841-43f4-a8d4-ecbe34729bb3",
    "a0d70002-4c16-4ba7-977a-d394920e13a3",
  ],
  variant: (name) => pick(KIIROO_TABLE, name, { proto: "2.1", maxLevel: 100 }),
  encode(level, v) {
    switch (v.proto) {
      case "2.1":
        return one(bytes(1, level));
      case "2.0":
        return one(bytes(level, 0, 0));
      case "1.0":
        return one(bytes(48 + level, 44, 10));
    }
  },
  // the Pulse stops after a second without a command; harmless for the others
  keepAliveMs: 1000,
};

// --- Svakom ---------------------------------------------------------------------------------

type SvakomVariant = Variant & { proto: 1 | 2 | 4 | 6 };

const SVAKOM_TABLE: readonly [readonly string[], SvakomVariant][] = [
  [["Aogu SUV", "Aogu SCB", "Vick NEO", "Vick Neo", "Emma NEO", "Phoenix NEO"], { proto: 1, maxLevel: 19, response: false }],
  [
    ["116", "117", "Edeny", "Viviana", "STG05A", "QH-SJ007A", "Cici 2", "Ella NEO", "Phoenix Neo 2", "FK008A", "Hannes NEO", "QH-SX007E"],
    { proto: 2, maxLevel: 10, response: false },
  ],
  [["B2CM6", "ERICA", "Ella", "Cici+ 2", "Mora Neo", "Chika", "Trysta Neo", "Mini Emma Neo"], { proto: 4, maxLevel: 10, response: false }],
  [["Emma Neo 2"], { proto: 4, maxLevel: 10, response: true }],
  [["CocoPro", "Echo 2", "Vick Neo 2"], { proto: 6, maxLevel: 10, response: false }],
];

export const SVAKOM: BleVibeProtocol<SvakomVariant> = {
  kind: "svakom",
  label: "Svakom",
  description: "Vibrator over Web Bluetooth (Emma, Vick, Phoenix, Ella, Cici, Echo, …)",
  names: SVAKOM_TABLE.flatMap(([n]) => n),
  services: [short("ffe0")],
  tx: [short("ffe1")],
  variant: (name) => pick(SVAKOM_TABLE, name, { proto: 2, maxLevel: 10, response: false }),
  encode(level, v) {
    const on = level >= 1 ? 1 : 0;
    switch (v.proto) {
      case 1:
        return one(bytes(0x55, 4, 3, 0, on, level));
      case 2:
        return one(bytes(0x55, 3, 3, 0, on, level));
      case 4:
        return one(bytes(0x55, 3, 0, 0, on, level));
      case 6:
        return one(bytes(0x55, 3, level > 0 ? 1 : 2, 0, on, level, 0));
    }
  },
  keepAliveMs: 1000,
};

// --- Hismith machines ------------------------------------------------------------------------

export const HISMITH: BleVibeProtocol = {
  kind: "hismith",
  label: "Hismith machine",
  description: "Sex machine over Web Bluetooth: the script's intensity sets the speed",
  names: ["HISMITH", "\u0007HISMITH", "HISMITH S1", "HISMITH S3", "HISMITH Max", "Hismith Mini"],
  services: [short("ffe5")],
  tx: [short("ffe9")],
  variant: () => ({ maxLevel: 100 }),
  encode: (level) => one(bytes(0xaa, 0x04, level, level + 4)),
};

// --- Lovehoney (Desire app toys) -------------------------------------------------------------

export const LOVEHONEY: BleVibeProtocol = {
  kind: "lovehoney",
  label: "Lovehoney",
  description: "Vibrator over Web Bluetooth (Love Egg, Knicker Vibe, Prostate Vibe)",
  names: ["PROSTATE VIBE", "KNICKER VIBE", "LOVE EGG"],
  services: [short("ff00")],
  tx: [short("ff01")],
  variant: () => ({ maxLevel: 127, response: true }),
  encode: (level) => one(bytes(0xf3, 1, level)),
};

// --- Vibratissimo ----------------------------------------------------------------------------

const VIBRATISSIMO_SERVICE = "00001523-1212-efde-1523-785feabcd123";

export const VIBRATISSIMO: BleVibeProtocol = {
  kind: "vibratissimo",
  label: "Vibratissimo",
  description: "Vibrator over Web Bluetooth (Vibratissimo, Licker, Secret Kiss, Rabbit)",
  namePrefixes: ["Vibratissimo", "Licker", "SecretKiss", "Womenizer", "Rabbit", "VIB22"],
  services: [VIBRATISSIMO_SERVICE],
  tx: ["00001526-1212-efde-1523-785feabcd123"],
  variant: () => ({ maxLevel: 255 }),
  // mode: follow the level writes
  init: () => [{ bytes: bytes(3, 0), char: "00001524-1212-efde-1523-785feabcd123" }],
  encode: (level) => one(bytes(level, 0)),
  keepAliveMs: 1000,
};

// --- Zalo ------------------------------------------------------------------------------------

type ZaloVariant = Variant & { vibByte: 1 | 2 };

export const ZALO: BleVibeProtocol<ZaloVariant> = {
  kind: "zalo",
  label: "Zalo",
  description: "Vibrator over Web Bluetooth (Jeanne, King, Queen)",
  names: ["ZALO-Queen", "ZALO-King", "ZALO-Jeanne"],
  services: [short("fff0")],
  tx: [short("fff1")],
  // the Queen's first byte is its oscillator, the vibration comes second
  variant: (name) => ({ maxLevel: 8, response: true, vibByte: name === "ZALO-Queen" ? 2 : 1 }),
  encode: (level, v) => one(v.vibByte === 2 ? bytes(1, 0, level) : bytes(1, level, 0)),
};

/** every family, in the order the devices page lists them */
export const BLE_VIBE_PROTOCOLS: readonly BleVibeProtocol<any>[] = [
  WEVIBE,
  MAGIC_MOTION,
  KIIROO,
  SVAKOM,
  LOVEHONEY,
  VIBRATISSIMO,
  ZALO,
  HISMITH,
];

/** a level 0..1 as the variant's integer level 0..maxLevel (rounded, like the Lovense level) */
export function toVariantLevel(fraction: number, v: Variant): number {
  if (!Number.isFinite(fraction) || fraction <= 0) return 0;
  return Math.min(v.maxLevel, Math.round((fraction >= 1 ? 1 : fraction) * v.maxLevel));
}
