import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  BATTERY_SERVICE,
  BLE_VIBE_PROTOCOLS,
  HISMITH,
  KIIROO,
  LOVEHONEY,
  MAGIC_MOTION,
  matchesName,
  requestOptions,
  SVAKOM,
  toVariantLevel,
  VIBRATISSIMO,
  WEVIBE,
  ZALO,
  type BleVibeProtocol,
} from "../../src/blevibe/protocols.ts";
import { DEFAULT_DRIVER_INFO } from "../../src/devices/registry.ts";

/** the bytes of every write for a level, as plain arrays */
function enc(p: BleVibeProtocol<any>, name: string | undefined, level: number, prev?: number): number[][] {
  return p.encode(level, p.variant(name), prev).map((w) => [...w.bytes]);
}

describe("blevibe protocols", () => {
  it("every family has a kind of its own, names or prefixes, a service and a driver label", () => {
    const kinds = BLE_VIBE_PROTOCOLS.map((p) => p.kind);
    assert.equal(new Set(kinds).size, kinds.length);
    for (const p of BLE_VIBE_PROTOCOLS) {
      assert.ok((p.names?.length ?? 0) + (p.namePrefixes?.length ?? 0) > 0, p.kind);
      assert.ok(p.services.length > 0, p.kind);
      assert.equal(DEFAULT_DRIVER_INFO[p.kind].label, p.label);
      // a level of 0 is always a valid, non-empty command
      assert.ok(p.encode(0, p.variant(undefined), undefined).length > 0, p.kind);
    }
  });

  it("asks the picker for the names and prefixes, and grants the command and battery services", () => {
    const o = requestOptions(VIBRATISSIMO);
    assert.deepEqual(o.filters[0], { namePrefix: "Vibratissimo" });
    assert.deepEqual(o.optionalServices, ["00001523-1212-efde-1523-785feabcd123", BATTERY_SERVICE]);
    assert.deepEqual(requestOptions(ZALO).filters, [{ name: "ZALO-Queen" }, { name: "ZALO-King" }, { name: "ZALO-Jeanne" }]);
    assert.ok(matchesName(VIBRATISSIMO, "Vibratissimo Pocket"));
    assert.ok(matchesName(WEVIBE, "Sync"));
    assert.ok(!matchesName(WEVIBE, "Syncopation"));
    assert.ok(!matchesName(WEVIBE, null));
  });

  it("scales 0..1 to the model's steps", () => {
    assert.equal(toVariantLevel(0, { maxLevel: 15 }), 0);
    assert.equal(toVariantLevel(1, { maxLevel: 15 }), 15);
    assert.equal(toVariantLevel(2, { maxLevel: 15 }), 15);
    assert.equal(toVariantLevel(0.5, { maxLevel: 10 }), 5);
    assert.equal(toVariantLevel(Number.NaN, { maxLevel: 10 }), 0);
  });

  it("We-Vibe: legacy, 8-bit and Chorus commands by model", () => {
    assert.equal(WEVIBE.variant("Sync").maxLevel, 15);
    assert.deepEqual(enc(WEVIBE, "Sync", 7), [[0x0f, 3, 0, 7, 0, 3, 0, 0]]);
    assert.deepEqual(enc(WEVIBE, "Sync", 0), [[0x0f, 0, 0, 0, 0, 0, 0, 0]]);
    assert.equal(WEVIBE.variant("Melt").maxLevel, 22);
    assert.equal(WEVIBE.variant("Nova 2").maxLevel, 27);
    assert.deepEqual(enc(WEVIBE, "Nova 2", 10), [[0x0f, 3, 0, 13, 3, 2, 0, 0]]);
    assert.deepEqual(enc(WEVIBE, "Nova 2", 0), [[0x0f, 0, 0, 3, 3, 0, 0, 0]]);
    // the Chorus wakes with an empty "on" when it was off
    assert.equal(WEVIBE.variant("Chorus").maxLevel, 30);
    assert.deepEqual(enc(WEVIBE, "Chorus", 12, 0), [
      [0x0f, 3, 0, 0, 0, 0, 0, 0],
      [0x0f, 3, 0, 12, 0, 1, 0, 0],
    ]);
    assert.deepEqual(enc(WEVIBE, "Chorus", 12, 5), [[0x0f, 3, 0, 12, 0, 1, 0, 0]]);
  });

  it("Magic Motion: four command generations", () => {
    assert.deepEqual(enc(MAGIC_MOTION, "Flamingo", 40), [[0x0b, 0xff, 4, 10, 50, 50, 0, 4, 8, 40, 100, 0]]);
    assert.deepEqual(enc(MAGIC_MOTION, "Eidolon", 40), [[0x10, 0xff, 4, 10, 50, 10, 0, 4, 8, 40, 100, 0, 4, 8, 0, 100, 1]]);
    assert.equal(MAGIC_MOTION.variant("Krush").maxLevel, 77);
    assert.deepEqual(enc(MAGIC_MOTION, "Krush", 77), [[0x0b, 0xff, 4, 10, 70, 70, 0, 4, 8, 77, 100, 0]]);
    assert.deepEqual(enc(MAGIC_MOTION, "nyx", 9), [[0x10, 0xff, 4, 10, 50, 50, 0, 4, 8, 9, 100, 0, 4, 8, 9, 100, 1]]);
    assert.equal(MAGIC_MOTION.variant("Eidolon").response, true);
    assert.equal(MAGIC_MOTION.variant("Flamingo").response, false);
  });

  it("Kiiroo: 2.1, 2.0 and the first Pearl", () => {
    assert.deepEqual(enc(KIIROO, "Cliona", 55), [[1, 55]]);
    assert.deepEqual(enc(KIIROO, "Pearl2", 55), [[55, 0, 0]]);
    assert.equal(KIIROO.variant("PEARL").maxLevel, 4);
    assert.deepEqual(enc(KIIROO, "PEARL", 3), [[51, 44, 10]]);
    assert.equal(KIIROO.variant("Pulse Interactive").maxLevel, 6);
  });

  it("Svakom: per-generation commands, resent every second", () => {
    assert.equal(SVAKOM.keepAliveMs, 1000);
    assert.equal(SVAKOM.variant("Emma NEO").maxLevel, 19);
    assert.deepEqual(enc(SVAKOM, "Emma NEO", 19), [[0x55, 4, 3, 0, 1, 19]]);
    assert.deepEqual(enc(SVAKOM, "Emma NEO", 0), [[0x55, 4, 3, 0, 0, 0]]);
    assert.deepEqual(enc(SVAKOM, "Ella NEO", 4), [[0x55, 3, 3, 0, 1, 4]]);
    assert.deepEqual(enc(SVAKOM, "Chika", 4), [[0x55, 3, 0, 0, 1, 4]]);
    assert.deepEqual(enc(SVAKOM, "Echo 2", 4), [[0x55, 3, 1, 0, 1, 4, 0]]);
    assert.deepEqual(enc(SVAKOM, "Echo 2", 0), [[0x55, 3, 2, 0, 0, 0, 0]]);
    assert.equal(SVAKOM.variant("Emma Neo 2").response, true);
  });

  it("Hismith, Lovehoney, Vibratissimo, Zalo", () => {
    assert.deepEqual(enc(HISMITH, "HISMITH", 50), [[0xaa, 4, 50, 54]]);
    assert.deepEqual(enc(LOVEHONEY, "LOVE EGG", 127), [[0xf3, 1, 127]]);
    assert.deepEqual(enc(VIBRATISSIMO, "Vibratissimo", 200), [[200, 0]]);
    const init = VIBRATISSIMO.init!(VIBRATISSIMO.variant(undefined));
    assert.deepEqual([...init[0]!.bytes], [3, 0]);
    assert.equal(init[0]!.char, "00001524-1212-efde-1523-785feabcd123");
    assert.deepEqual(enc(ZALO, "ZALO-Jeanne", 8), [[1, 8, 0]]);
    assert.deepEqual(enc(ZALO, "ZALO-Queen", 8), [[1, 0, 8]]);
  });
});
