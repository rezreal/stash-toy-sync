// The Shockspot's actuator controller speaks Modbus RTU over RS-485 (a USB
// adapter, 19200 baud 8N1, slave 1). This file builds the request frames and
// reads the replies: CRC, the three function codes it needs, and the status
// block. Pure.
//
// Register and coil map, as the rod bridge (github.com/rezreal/rod,
// src/modbus/protocol.rs) and knock-rod use them and the controller's Modbus
// manual defines them:
// - 0x9000, 10 registers: PNOW (position, 0.01 mm, two words high first),
//   ALMC (alarm code), DIPM (inputs), DIPO, DSS1, DSS2, DSSE, STAT (two words)
// - 0x9900, 9 registers: a move: target (0.01 mm), positioning band, speed
//   (0.01 mm/s), acceleration (0.01 G), push current, control flags. Only the
//   trapezoid profile exists here: the control-flag bits some sources call
//   S-motion / filter are reserved on this controller and make it refuse the
//   move with alarm 0xA3, so the flags are always 0.
// - coils: servo on, alarm reset, home, Modbus/PIO switch, deceleration
//   stop; the edge-triggered ones are written on, then off. The controller
//   also has a "release the holding brake" coil, unused: the machine has no
//   working brake (with the servo off the rod moves freely, whatever the
//   controller reports), so servo off simply means loose.

export const SLAVE = 1;
export const BAUD_RATE = 19200;

export const FC_READ_HOLDING = 0x03;
export const FC_WRITE_COIL = 0x05;
export const FC_WRITE_REGISTERS = 0x10;

export const REG_STATUS = 0x9000;
export const STATUS_LEN = 10;
export const REG_MOVE = 0x9900;
export const MOVE_LEN = 9;

export const COIL_SERVO = 0x0403;
export const COIL_ALARM_RESET = 0x0407;
export const COIL_HOME = 0x040b;
export const COIL_MODBUS = 0x0427;
export const COIL_DECEL_STOP = 0x042c;

/** DSS1 bits */
export const DSS1_PEND = 1 << 3;
export const DSS1_HEND = 1 << 4;
export const DSS1_ALMH = 1 << 10;
export const DSS1_SV = 1 << 12;
export const DSS1_EMGS = 1 << 15;
/** DSSE bits */
export const DSSE_MOVE = 1 << 5;
export const DSSE_GHMS = 1 << 11;

/** the controller's speed limits, 0.01 mm/s */
export const VCMD_MIN = 1;
export const VCMD_MAX = 50000;
/** the positioning band of every move, 0.01 mm (0.1 mm, as knock-rod) */
export const POSITION_BAND = 10;

/** Modbus CRC-16 (polynomial 0xA001, start 0xFFFF) */
export function crc16(bytes: Uint8Array, length = bytes.length): number {
  let crc = 0xffff;
  for (let i = 0; i < length; i++) {
    crc ^= bytes[i]!;
    for (let b = 0; b < 8; b++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
  }
  return crc;
}

/** the PDU with slave address in front and the CRC (low byte first) behind */
function frame(slave: number, pdu: readonly number[]): Uint8Array {
  const out = new Uint8Array(pdu.length + 3);
  out[0] = slave & 0xff;
  out.set(pdu.map((v) => v & 0xff), 1);
  const crc = crc16(out, out.length - 2);
  out[out.length - 2] = crc & 0xff;
  out[out.length - 1] = crc >>> 8;
  return out;
}

const hi = (v: number) => (v >>> 8) & 0xff;
const lo = (v: number) => v & 0xff;

export interface Request {
  bytes: Uint8Array;
  fc: number;
  /** the length of a normal reply */
  replyLength: number;
}

export function readHolding(addr: number, count: number, slave = SLAVE): Request {
  return { bytes: frame(slave, [FC_READ_HOLDING, hi(addr), lo(addr), hi(count), lo(count)]), fc: FC_READ_HOLDING, replyLength: 5 + 2 * count };
}

export function writeCoil(addr: number, on: boolean, slave = SLAVE): Request {
  return { bytes: frame(slave, [FC_WRITE_COIL, hi(addr), lo(addr), on ? 0xff : 0, 0]), fc: FC_WRITE_COIL, replyLength: 8 };
}

export function writeRegisters(addr: number, values: readonly number[], slave = SLAVE): Request {
  const pdu = [FC_WRITE_REGISTERS, hi(addr), lo(addr), hi(values.length), lo(values.length), values.length * 2];
  for (const v of values) pdu.push(hi(v), lo(v));
  return { bytes: frame(slave, pdu), fc: FC_WRITE_REGISTERS, replyLength: 8 };
}

/** the 9 move registers: target 0.01 mm, speed 0.01 mm/s, acceleration 0.01 G (trapezoid, no push) */
export function moveRegisters(targetCenti: number, speedCenti: number, accelCenti: number): number[] {
  const pos = Math.round(targetCenti) >>> 0;
  const vel = Math.min(VCMD_MAX, Math.max(VCMD_MIN, Math.round(speedCenti))) >>> 0;
  const acc = Math.min(0xffff, Math.max(1, Math.round(accelCenti)));
  return [pos >>> 16, pos & 0xffff, 0, POSITION_BAND, vel >>> 16, vel & 0xffff, acc, 0, 0];
}

export function moveRequest(targetCenti: number, speedCenti: number, accelCenti: number, slave = SLAVE): Request {
  return writeRegisters(REG_MOVE, moveRegisters(targetCenti, speedCenti, accelCenti), slave);
}

export class ModbusError extends Error {
  /** the exception code of an exception reply; undefined for a broken reply */
  readonly exception?: number;
  constructor(message: string, exception?: number) {
    super(message);
    this.name = "ModbusError";
    this.exception = exception;
  }
}

/**
 * How many bytes the reply to `req` has, judged from what arrived so far:
 * the normal length, or 5 for an exception reply; undefined until the
 * function code byte is there.
 */
export function expectedReplyLength(req: Request, received: Uint8Array): number | undefined {
  if (received.length < 2) return undefined;
  return received[1]! & 0x80 ? 5 : req.replyLength;
}

/**
 * Checks a complete reply to `req` and returns its register values (empty
 * for writes). Throws ModbusError for a bad CRC, a different slave or
 * function, or an exception reply.
 */
export function parseReply(req: Request, reply: Uint8Array, slave = SLAVE): number[] {
  const n = reply.length;
  if (n < 5) throw new ModbusError(`short reply (${n} bytes)`);
  const crc = reply[n - 2]! | (reply[n - 1]! << 8);
  if (crc16(reply, n - 2) !== crc) throw new ModbusError("CRC mismatch");
  if (reply[0] !== slave) throw new ModbusError(`reply from slave ${reply[0]}`);
  if (reply[1] === (req.fc | 0x80)) throw new ModbusError(`exception ${reply[2]}`, reply[2]);
  if (reply[1] !== req.fc) throw new ModbusError(`reply to function ${reply[1]}`);
  if (req.fc !== FC_READ_HOLDING) {
    // writes echo address and value / count
    for (let i = 2; i < 6; i++) if (reply[i] !== req.bytes[i]) throw new ModbusError("write not echoed");
    return [];
  }
  const count = reply[2]! / 2;
  if (n !== 5 + reply[2]!) throw new ModbusError("length mismatch");
  const out: number[] = [];
  for (let i = 0; i < count; i++) out.push((reply[3 + 2 * i]! << 8) | reply[4 + 2 * i]!);
  return out;
}

export interface Status {
  /** present position, mm */
  positionMm: number;
  /** alarm code, 0 = none */
  alarm: number;
  /** the controller's hand switch input (DIPM bit 0) */
  handSwitch: boolean;
  dss1: number;
  dsse: number;
  homed: boolean;
  servoOn: boolean;
  /** positioning complete */
  inPosition: boolean;
  moving: boolean;
  homing: boolean;
  emergencyStop: boolean;
}

export function parseStatus(regs: readonly number[]): Status {
  if (regs.length < STATUS_LEN) throw new ModbusError(`status block of ${regs.length} registers`);
  const pnow = ((regs[0]! << 16) | regs[1]!) | 0;
  const dss1 = regs[5]!;
  const dsse = regs[7]!;
  return {
    positionMm: pnow / 100,
    alarm: regs[2]!,
    handSwitch: (regs[3]! & 1) !== 0,
    dss1,
    dsse,
    homed: (dss1 & DSS1_HEND) !== 0,
    servoOn: (dss1 & DSS1_SV) !== 0,
    inPosition: (dss1 & DSS1_PEND) !== 0,
    moving: (dsse & DSSE_MOVE) !== 0,
    homing: (dsse & DSSE_GHMS) !== 0,
    emergencyStop: (dss1 & DSS1_EMGS) !== 0,
  };
}

/** "0x00A3" */
export function alarmText(code: number): string {
  return `0x${code.toString(16).toUpperCase().padStart(4, "0")}`;
}
