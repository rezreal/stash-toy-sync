import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  CIVET_BATTERY,
  CIVET_BATTERY_SERVICE,
  CIVET_NOTIFY,
  CIVET_SERVICE,
  CIVET_WRITE,
  isCivetName,
  orientationCommand,
  parseBattery,
  parsePressure,
  reportCommand,
  zeroCommand,
} from "../../src/civet/protocol.ts";

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const bytes = (h: string) => new Uint8Array((h.match(/../g) ?? []).map((x) => parseInt(x, 16)));

describe("Civet protocol", () => {
  it("uses the documented services and characteristics", () => {
    assert.equal(CIVET_SERVICE, "0000180c-0000-1000-8000-00805f9b34fb");
    assert.equal(CIVET_WRITE, "0000150a-0000-1000-8000-00805f9b34fb");
    assert.equal(CIVET_NOTIFY, "0000150b-0000-1000-8000-00805f9b34fb");
    assert.equal(CIVET_BATTERY_SERVICE, "0000180a-0000-1000-8000-00805f9b34fb");
    assert.equal(CIVET_BATTERY, "00001500-0000-1000-8000-00805f9b34fb");
  });

  it("knows a Civet by its name, and not a Coyote 3.0", () => {
    assert.equal(isCivetName("47L124000"), true);
    assert.equal(isCivetName("47L121000"), false);
    assert.equal(isCivetName(""), false);
    assert.equal(isCivetName(null), false);
  });

  it("builds the 50 command: 17 bytes, start with D0 and stop with 00", () => {
    assert.equal(hex(reportCommand(true)), "5001d0" + "00".repeat(14));
    assert.equal(hex(reportCommand(false)), "500100" + "00".repeat(14));
    assert.equal(reportCommand(true).length, 17);
  });

  it("builds the 66 commands exactly as the spec writes them", () => {
    assert.equal(hex(zeroCommand()), "66000000000000000000000002");
    assert.equal(hex(orientationCommand(1)), "66000000000000000000010000");
    assert.equal(hex(orientationCommand(3)), "66000000000000000000030000");
    assert.equal(zeroCommand().length, 13);
  });

  it("reads the pressure of a D0 message: int16 little endian at bytes 8 and 9, in 1/100 kPa", () => {
    // the spec's examples: 1603 = 7.9 kPa, A806 = 17.04 kPa
    assert.equal(parsePressure(bytes("d001" + "00".repeat(6) + "1603" + "00".repeat(7))), 7.9);
    assert.equal(parsePressure(bytes("d001" + "00".repeat(6) + "a806" + "00".repeat(7))), 17.04);
    // below the zero point
    assert.equal(parsePressure(bytes("d001" + "00".repeat(6) + "9cff" + "00".repeat(7))), -1);
  });

  it("reads a D0 message from a view into a larger buffer", () => {
    const whole = bytes("ffff" + "d001" + "00".repeat(6) + "1603" + "00".repeat(7));
    assert.equal(parsePressure(new Uint8Array(whole.buffer, 2)), 7.9);
  });

  it("ignores other messages and short ones", () => {
    assert.equal(parsePressure(bytes("5101" + "00".repeat(15))), undefined);
    assert.equal(parsePressure(bytes("d001000000")), undefined);
    assert.equal(parsePressure(new Uint8Array(0)), undefined);
  });

  it("reads the battery byte", () => {
    assert.equal(parseBattery(new Uint8Array([73])), 73);
    assert.equal(parseBattery(new Uint8Array([0])), 0);
    assert.equal(parseBattery(new Uint8Array([200])), undefined);
    assert.equal(parseBattery(new Uint8Array(0)), undefined);
  });
});
