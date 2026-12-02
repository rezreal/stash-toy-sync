// DG-Lab Civet edging sensor ("47L124000") wire format. Pure.
// Spec: https://github.com/dungeonlab-open/dglab-bluetooth-protocol/blob/main/civet-edging-sensor/README.md
//
// Service 0x180c: every command is written to 0x150a, every message comes
// back as a notification on 0x150b. Battery: service 0x180a, characteristic
// 0x1500, one byte 0..100. (The same UUIDs as the Coyote 3.0, and a name
// from the same family: only the name tells the two apart.)
//
// 50 (17 bytes): [0x50, indicator colour, 0xD0 = report / 0x00 = stop, 14 × 0]
//   starts or stops the pressure reports.
// D0 (17 bytes), one every 100 ms while reporting:
//   [0xD0, indicator colour, …, pressure as int16 little endian in bytes 8
//   and 9, …]; the value is 1/100 kPa.
// 66 (13 bytes): [0x66, 9 × 0, display orientation (1 or 3; 0 = keep),
//   0x00, 0x02 = zero the pressure reading (0x00, 0x00 = keep)].

const sig = (short: string) => `0000${short}-0000-1000-8000-00805f9b34fb`;

export const CIVET_SERVICE = sig("180c");
export const CIVET_WRITE = sig("150a");
export const CIVET_NOTIFY = sig("150b");
export const CIVET_BATTERY_SERVICE = sig("180a");
export const CIVET_BATTERY = sig("1500");

/** the Bluetooth name is "47L124000" */
export const CIVET_NAME_PREFIX = "47L124";

export const CMD_REPORT = 0x50;
export const MSG_PRESSURE = 0xd0;
export const CMD_SETUP = 0x66;
/** the indicator colour sent with the 50 command (the spec's example: 01 = yellow) */
export const INDICATOR_YELLOW = 0x01;
/**
 * The sensor's indicator has six colours (its manual: yellow, red, purple,
 * blue, cyan, green). The spec names only 01 = yellow; that the others are
 * 2..6, and in which order, is an assumption to be confirmed on a device.
 */
export const COLOUR_COUNT = 6;

/** a stored colour value, or yellow when it isn't one of 1..COLOUR_COUNT */
export function colourValue(v: number): number {
  return Number.isInteger(v) && v >= 1 && v <= COLOUR_COUNT ? v : INDICATOR_YELLOW;
}
/** where the D0 message carries the pressure */
export const PRESSURE_OFFSET = 8;
/** the two display orientations the 66 command takes */
export type Orientation = 1 | 3;

/** a granted device with this name is a Civet (and not a Coyote 3.0, whose name starts alike) */
export function isCivetName(name: string | null | undefined): boolean {
  return !!name && name.startsWith(CIVET_NAME_PREFIX);
}

/** the 50 command: start (or stop) the pressure reports */
export function reportCommand(on: boolean, colour: number = INDICATOR_YELLOW): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(17);
  out[0] = CMD_REPORT;
  out[1] = colour & 0xff;
  out[2] = on ? MSG_PRESSURE : 0x00;
  return out;
}

/** the 66 command that makes the current pressure the new zero */
export function zeroCommand(): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(13);
  out[0] = CMD_SETUP;
  out[12] = 0x02;
  return out;
}

/** the 66 command that turns the display to `orientation` */
export function orientationCommand(orientation: Orientation): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(13);
  out[0] = CMD_SETUP;
  out[10] = orientation === 3 ? 3 : 1;
  return out;
}

/** the pressure of a D0 message in kPa (two decimals); undefined for anything else */
export function parsePressure(bytes: Uint8Array): number | undefined {
  if (bytes.length < PRESSURE_OFFSET + 2 || bytes[0] !== MSG_PRESSURE) return undefined;
  const raw = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getInt16(PRESSURE_OFFSET, true);
  return raw / 100;
}

/** the battery level 0..100; undefined when the byte isn't one */
export function parseBattery(bytes: Uint8Array): number | undefined {
  const v = bytes[0];
  if (v === undefined || v > 100) return undefined;
  return v;
}
