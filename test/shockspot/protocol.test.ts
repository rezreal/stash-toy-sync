import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  crc16,
  expectedReplyLength,
  ModbusError,
  moveRegisters,
  parseReply,
  parseStatus,
  readHolding,
  writeCoil,
  writeRegisters,
  COIL_SERVO,
  REG_MOVE,
} from "../../src/shockspot/modbus.ts";
import {
  accelForSoftness,
  DEFAULT_SETTINGS,
  easedLimits,
  easeFactor,
  trapezoidAt,
  trapezoidMs,
  normalizeSettings,
  planMove,
  positionOf,
  reach,
  reachWarning,
  readSoftness,
  targetMm,
} from "../../src/shockspot/motion.ts";

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join(" ");

/** a reply with its CRC appended */
function reply(bytes: number[]): Uint8Array {
  const out = new Uint8Array(bytes.length + 2);
  out.set(bytes);
  const c = crc16(out, bytes.length);
  out[bytes.length] = c & 0xff;
  out[bytes.length + 1] = c >>> 8;
  return out;
}

describe("Shockspot Modbus frames", () => {
  it("computes the Modbus CRC (the spec's example frame)", () => {
    assert.equal(hex(readHolding(0x0000, 10).bytes), "01 03 00 00 00 0a c5 cd");
  });

  it("builds coil writes and the move block, high word first", () => {
    assert.equal(hex(writeCoil(COIL_SERVO, true).bytes).slice(0, 17), "01 05 04 03 ff 00");
    assert.equal(hex(writeCoil(COIL_SERVO, false).bytes).slice(0, 17), "01 05 04 03 00 00");
    // 150.00 mm, 300.00 mm/s, 0.30 G
    assert.deepEqual(moveRegisters(15000, 30000, 30), [0, 15000, 0, 10, 0, 30000, 30, 0, 0]);
    // speed clamped to the controller's 1..50000, control flags always 0 (trapezoid)
    assert.deepEqual(moveRegisters(70000, 99999, 5).slice(0, 2), [1, 70000 - 65536]);
    assert.equal(moveRegisters(0, 99999, 5)[5], 50000);
    assert.equal(moveRegisters(0, 0, 5)[5], 1);
    assert.equal(moveRegisters(0, 100, 5)[8], 0);
    const req = writeRegisters(REG_MOVE, moveRegisters(100, 100, 10));
    assert.equal(req.bytes.length, 7 + 18 + 2);
    assert.equal(hex(req.bytes).slice(0, 20), "01 10 99 00 00 09 12");
  });

  it("reads replies: registers, write echoes, exceptions and broken frames", () => {
    const read = readHolding(0x9000, 2);
    assert.deepEqual(parseReply(read, reply([1, 3, 4, 0x12, 0x34, 0xab, 0xcd])), [0x1234, 0xabcd]);
    const w = writeCoil(COIL_SERVO, true);
    assert.deepEqual(parseReply(w, w.bytes), []);
    const ex = reply([1, 0x85, 2]);
    assert.equal(expectedReplyLength(w, ex), 5);
    assert.equal(expectedReplyLength(w, new Uint8Array([1])), undefined);
    assert.throws(() => parseReply(w, ex), (e: unknown) => e instanceof ModbusError && e.exception === 2);
    const bad = reply([1, 3, 4, 0x12, 0x34, 0xab, 0xcd]);
    bad[3] ^= 1;
    assert.throws(() => parseReply(read, bad), /CRC/);
    assert.throws(() => parseReply(read, reply([2, 3, 4, 0, 0, 0, 0])), /slave 2/);
  });

  it("decodes the status block", () => {
    const s = parseStatus([0, 15000, 0, 1, 0, (1 << 4) | (1 << 12) | (1 << 3), 0, 1 << 5, 0, 0]);
    assert.equal(s.positionMm, 150);
    assert.equal(s.homed, true);
    assert.equal(s.servoOn, true);
    assert.equal(s.inPosition, true);
    assert.equal(s.moving, true);
    assert.equal(s.handSwitch, true);
    assert.equal(s.alarm, 0);
    assert.equal(parseStatus([0xffff, 0xfc18, 0xa3, 0, 0, 0, 0, 0, 0, 0]).positionMm, -10);
  });
});

describe("Shockspot motion", () => {
  it("normalizes settings and softness leniently", () => {
    assert.deepEqual(normalizeSettings(undefined), DEFAULT_SETTINGS);
    const s = normalizeSettings({ strokeMm: 300, originMm: "40", depthMm: 999, maxSpeed: 9000, softness: -5, deepAt: "top", probeReleasesBrake: false, easeInS: 99 });
    assert.deepEqual(s, { strokeMm: 300, originMm: 40, depthMm: 300, maxSpeed: 500, softness: 0, deepAt: "top", liesFlat: false, easeInS: 10 });
    assert.equal(normalizeSettings({ liesFlat: true, probeReleasesBrake: false }).liesFlat, true, "the new name wins");
    assert.equal(normalizeSettings({ strokeMm: 123 }).strokeMm, 200, "not a size the machine comes in");
    assert.equal(normalizeSettings({ strokeMm: 100 }).strokeMm, 200, "4 in exists for the actuator, not the Shockspot");
    assert.equal(normalizeSettings({ originMm: 500 }).originMm, 197, "never past the end stop margin");
    assert.equal(readSoftness("33.4"), 33);
    assert.equal(readSoftness(150), 100);
    assert.equal(readSoftness("x"), undefined);
  });

  it("runs the script between the entry point and the depth, deep at the script's bottom by default", () => {
    const s = normalizeSettings({ strokeMm: 200, originMm: 50, depthMm: 100 });
    assert.equal(targetMm(0, s), 150);
    assert.equal(targetMm(1, s), 50);
    assert.equal(targetMm(0.5, s), 100);
    assert.equal(targetMm(0, { ...s, deepAt: "top" }), 50);
    assert.equal(positionOf(150, s), 0);
    assert.equal(positionOf(50, s), 1);
  });

  it("warns when the depth runs past the end of the stroke, and uses what fits", () => {
    const s = normalizeSettings({ strokeMm: 200, originMm: 120, depthMm: 100 });
    const r = reach(s);
    assert.equal(r.short, true);
    assert.equal(r.farMm, 197);
    assert.equal(r.depthMm, 77);
    assert.equal(targetMm(0, s), 197);
    assert.match(reachWarning(s)!, /Only 77 mm of the 100 mm depth fit beyond the entry point \(120 mm\)/);
    assert.equal(reachWarning(normalizeSettings({ originMm: 50, depthMm: 100 })), undefined);
  });

  it("turns softness into acceleration: 0.5 G snappy, 0.05 G soft", () => {
    assert.ok(Math.abs(accelForSoftness(0) - 0.5) < 1e-9);
    assert.ok(Math.abs(accelForSoftness(100) - 0.05) < 1e-9);
    assert.ok(Math.abs(accelForSoftness(50) - Math.sqrt(0.025)) < 1e-9);
  });

  it("picks the cruise speed so the trapezoid move takes exactly the time asked", () => {
    const a = 0.3;
    const m = planMove(0, 100, 1000, a, 500);
    assert.equal(m.shortened, false);
    assert.equal(m.targetMm, 100);
    const acc = a * 9806.65;
    const t = 100 / m.speed + m.speed / acc;
    assert.ok(Math.abs(t - 1) < 1e-6, `takes ${t} s`);
    assert.ok(m.speed > 100, "faster than the average speed (it has to accelerate)");
  });

  it("shortens a move that can't arrive in time instead of arriving late", () => {
    // 0.05 G over 200 ms reaches at most a·T²/4 ≈ 4.9 mm
    const soft = planMove(0, 100, 200, 0.05, 500);
    assert.equal(soft.shortened, true);
    assert.ok(Math.abs(soft.targetMm - (0.05 * 9806.65 * 0.04) / 4) < 1e-6);
    // capped by the top speed: 100 mm/s for 500 ms with a hard acceleration
    const capped = planMove(50, 0, 500, 0.5, 100);
    assert.equal(capped.shortened, true);
    assert.equal(capped.speed, 100);
    assert.ok(capped.targetMm > 0 && capped.targetMm < 50);
    assert.equal(planMove(10, 10, 100, 0.3, 300).shortened, false);
  });
});

describe("Shockspot easing and the trapezoid model", () => {
  it("eases from soft and slow to the settings", () => {
    assert.equal(easeFactor(0, 2), 0);
    assert.equal(easeFactor(1000, 2), 0.5);
    assert.equal(easeFactor(5000, 2), 1);
    assert.equal(easeFactor(0, 0), 1, "off");
    assert.equal(easeFactor(-Infinity, 2), 1, "never started");
    const start = easedLimits(0, 300, 0);
    assert.ok(Math.abs(start.accelG - 0.05) < 1e-9);
    assert.equal(start.maxSpeed, 50);
    const full = easedLimits(0, 300, 1);
    assert.ok(Math.abs(full.accelG - 0.5) < 1e-9);
    assert.equal(full.maxSpeed, 300);
    assert.equal(easedLimits(0, 30, 0).maxSpeed, 30, "never above the top speed");
  });

  it("follows the controller's trapezoid and arrives when planMove says", () => {
    const m = planMove(10, 110, 800, 0.3, 500);
    const ms = trapezoidMs(10, 110, m.speed, m.accelG);
    assert.ok(Math.abs(ms - 800) < 0.5, `takes ${ms} ms`);
    assert.equal(trapezoidAt(10, 110, m.speed, m.accelG, 0), 10);
    assert.ok(Math.abs(trapezoidAt(10, 110, m.speed, m.accelG, 400) - 60) < 1e-6, "halfway at half time (symmetric)");
    assert.equal(trapezoidAt(10, 110, m.speed, m.accelG, 2000), 110);
    assert.ok(trapezoidAt(110, 10, m.speed, m.accelG, 100) < 110, "both directions");
    // a triangle (never reaches the speed)
    assert.ok(Math.abs(trapezoidAt(0, 1, 500, 0.05, trapezoidMs(0, 1, 500, 0.05)) - 1) < 1e-9);
  });
});
