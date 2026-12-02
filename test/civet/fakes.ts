// A fake Civet edging sensor on the shared fake Web Bluetooth: the command
// and notification characteristics, a battery level, and helpers to send a
// pressure report and to read back what was written.
import { CIVET_BATTERY, CIVET_BATTERY_SERVICE, CIVET_NOTIFY, CIVET_SERVICE, CIVET_WRITE } from "../../src/civet/protocol.ts";
import { FakeCharacteristic, FakeDevice, FakeService, props } from "../fakes/bluetooth.ts";

class BatteryCharacteristic extends FakeCharacteristic {
  level: number;
  constructor(level: number) {
    super(CIVET_BATTERY, props({ read: true, notify: true }));
    this.level = level;
  }
  override async readValue(): Promise<DataView> {
    return new DataView(new Uint8Array([this.level]).buffer);
  }
}

export interface FakeCivetOptions {
  id?: string;
  name?: string;
  battery?: number;
  /** a device without the sensor service (something else picked by mistake) */
  noService?: boolean;
}

export function fakeCivet(opts: FakeCivetOptions = {}) {
  const tx = new FakeCharacteristic(CIVET_WRITE, props({ write: true }));
  const rx = new FakeCharacteristic(CIVET_NOTIFY, props({ notify: true }));
  const battery = new BatteryCharacteristic(opts.battery ?? 80);
  const services = [new FakeService(CIVET_BATTERY_SERVICE, [battery])];
  if (!opts.noService) services.unshift(new FakeService(CIVET_SERVICE, [tx, rx]));
  const dev = new FakeDevice(opts.id ?? "civet-1", opts.name ?? "47L124000", services);
  return {
    tx,
    rx,
    battery,
    dev,
    /** a D0 message with this pressure (kPa) */
    report(kpa: number): void {
      const bytes = new Uint8Array(17);
      bytes[0] = 0xd0;
      bytes[1] = 0x01;
      new DataView(bytes.buffer).setInt16(8, Math.round(kpa * 100), true);
      rx.notifyText(String.fromCharCode(...bytes));
    },
    /** every command written so far, as bytes */
    sent(): number[][] {
      return tx.writes.map((w) => [...w.cmd].map((c) => c.charCodeAt(0)));
    },
  };
}

export type FakeCivet = ReturnType<typeof fakeCivet>;

const zeros = (n: number): number[] => new Array<number>(n).fill(0);
export const START = [0x50, 0x01, 0xd0, ...zeros(14)];
export const STOP = [0x50, 0x01, 0x00, ...zeros(14)];
export const ZERO = [0x66, ...zeros(11), 0x02];
export const FLIP_3 = [0x66, ...zeros(9), 0x03, 0x00, 0x00];
export const FLIP_1 = [0x66, ...zeros(9), 0x01, 0x00, 0x00];
