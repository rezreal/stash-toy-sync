// The Civet driver against a fake sensor: connecting, the pressure reports,
// the status' rate limit, stale reports, zero / flip, disconnecting, a
// dropped link, and several instances.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  createCivetDevice,
  COLOUR_KEY,
  DEVICE_KEY,
  MSG_GONE,
  MSG_IN_USE,
  MSG_NOT_CHOSEN,
  MSG_WRONG_DEVICE,
  PICKER_STALE_MS,
  roundPressure,
  STALE_MS,
  STATUS_MIN_MS,
  type CivetDeviceOptions,
} from "../../src/civet/device.ts";
import { CIVET_BATTERY_SERVICE, CIVET_SERVICE } from "../../src/civet/protocol.ts";
import { MSG_NO_BLUETOOTH } from "../../src/coyote/link.ts";
import { createClaimRegistry } from "../../src/devices/claims.ts";
import { isSensor } from "../../src/devices/sensor.ts";
import type { DeviceStatus, SensorReading } from "../../src/devices/types.ts";
import type { BluetoothDevice, BluetoothRemoteGATTServer } from "../../src/lovense/bluetooth.d.ts";
import { domError, FakeBluetooth, MemStorage } from "../fakes/bluetooth.ts";
import { FakeClock, flush } from "../fakes/clock.ts";
import { fakeContext } from "../fakes/context.ts";
import { fakeCivet, FLIP_1, FLIP_3, START, STOP, ZERO, type FakeCivetOptions } from "./fakes.ts";

const QUIET = { warn() {}, info() {} };

function setup(o: { civet?: FakeCivetOptions; bt?: FakeBluetooth; storage?: MemStorage; opts?: CivetDeviceOptions } = {}) {
  const f = fakeContext({}, new FakeClock(), { instance: { id: "civet", name: "DG-Lab Civet", ordinal: 1 } });
  const civet = fakeCivet(o.civet);
  const bt = o.bt ?? new FakeBluetooth(civet.dev);
  const storage = o.storage ?? new MemStorage();
  const d = createCivetDevice(f.ctx, { bluetooth: bt, storage, log: QUIET, ...o.opts });
  const statuses: DeviceStatus[] = [];
  d.onStatus((s) => statuses.push(s));
  const readings: SensorReading[] = [];
  d.onReading((r) => readings.push(r));
  return { ...f, civet, bt, storage, d, statuses, readings };
}

async function connected(o: Parameters<typeof setup>[0] = {}) {
  const s = setup(o);
  await s.d.connect();
  await flush();
  return s;
}

describe("Civet connect", () => {
  it("asks for the sensor by name with its two services, subscribes and starts the reports", async () => {
    const s = await connected();
    assert.deepEqual(s.bt.requests, [{ filters: [{ namePrefix: "47L124" }], optionalServices: [CIVET_SERVICE, CIVET_BATTERY_SERVICE] }]);
    assert.equal(s.civet.rx.notifying, true);
    assert.deepEqual(s.civet.sent(), [START]);
    assert.equal(s.d.kind, "civet");
    assert.equal(isSensor(s.d), true);
    assert.equal(s.d.id, "civet-1");
    assert.equal(s.storage.getItem(DEVICE_KEY), "civet-1");
    assert.deepEqual(s.d.status(), { connection: "connected", device: "47L124000", battery: 80, sensor: { pressure: null } });
    assert.deepEqual(
      s.statuses.map((x) => x.connection),
      ["connecting", "connected", "connected"],
      "connecting, connected, then the battery level",
    );
  });

  it("follows the battery level", async () => {
    const s = await connected();
    s.civet.battery.value = new DataView(new Uint8Array([42]).buffer);
    s.civet.battery.dispatch("characteristicvaluechanged");
    assert.equal(s.d.status().battery, 42);
  });

  it("explains a cancelled picker with how to make the sensor visible", async () => {
    const s = setup({ bt: new FakeBluetooth(domError("NotFoundError", "User cancelled the requestDevice() chooser.")) });
    await s.d.connect();
    assert.equal(s.d.status().connection, "error");
    assert.equal(s.d.status().message, MSG_NOT_CHOSEN);
    assert.match(MSG_NOT_CHOSEN, /five times/);
  });

  it("says when Web Bluetooth is missing", async () => {
    const f = fakeContext();
    const d = createCivetDevice(f.ctx, { bluetooth: undefined, storage: null, log: QUIET });
    await d.connect();
    assert.equal(d.status().connection, "error");
    assert.equal(d.status().message, MSG_NO_BLUETOOTH);
  });

  it("refuses a device without the sensor service, lets go of it and forgets it", async () => {
    const s = await connected({ civet: { noService: true }, storage: new MemStorage() });
    assert.equal(s.d.status().connection, "error");
    assert.equal(s.d.status().message, MSG_WRONG_DEVICE);
    assert.equal(s.civet.dev.gatt.connected, false);
    assert.equal(s.storage.getItem(DEVICE_KEY), null);
    assert.equal(s.ctx.claims.isClaimed("civet-1"), false);
  });

  it("leaves a sensor alone that another plugin in the page has connected", async () => {
    const s = setup();
    s.civet.dev.gatt.connected = true;
    await s.d.connect();
    assert.equal(s.d.status().message, MSG_IN_USE);
    assert.equal(s.civet.dev.gatt.connects, 0);
  });

  it("gives up a sensor that doesn't answer, and says what to check", async () => {
    const s = setup({ opts: { connectTimeoutMs: 5000 } });
    s.civet.dev.gatt.connect = () => new Promise<BluetoothRemoteGATTServer>(() => undefined);
    const p = s.d.connect();
    await flush();
    assert.equal(s.d.status().connection, "connecting");
    s.clock.advance(5000);
    await p;
    assert.equal(s.d.status().connection, "error");
    assert.match(s.d.status().message ?? "", /didn't answer/);
    assert.equal(s.ctx.claims.isClaimed("civet-1"), false);
  });

  it("a double-click opens one picker; a picker pending for a while is asked again", async () => {
    const s = setup();
    let asked = 0;
    const answers: ((d: BluetoothDevice) => void)[] = [];
    s.bt.requestDevice = (options) => {
      asked++;
      s.civet.dev.gatt.allowed = new Set((options.optionalServices ?? []).map(String));
      return new Promise<BluetoothDevice>((resolve) => answers.push(resolve));
    };
    void s.d.connect();
    void s.d.connect();
    await flush();
    assert.equal(asked, 1);
    s.clock.advance(PICKER_STALE_MS);
    const again = s.d.connect();
    await flush();
    assert.equal(asked, 2);
    answers[0]!(s.civet.dev); // the lost chooser's late answer changes nothing
    await flush();
    assert.equal(s.civet.dev.gatt.connects, 0);
    answers[1]!(s.civet.dev);
    await again;
    assert.equal(s.d.status().connection, "connected");
    assert.equal(s.civet.dev.gatt.connects, 1);
  });
});

describe("Civet readings", () => {
  it("passes every report on and keeps the last one", async () => {
    const s = await connected();
    assert.equal(s.d.reading(), undefined);
    s.clock.advance(100);
    s.civet.report(7.9);
    s.clock.advance(100);
    s.civet.report(17.04);
    assert.deepEqual(s.readings, [
      { pressure: 7.9, at: 100 },
      { pressure: 17.04, at: 200 },
    ]);
    assert.deepEqual(s.d.reading(), { pressure: 17.04, at: 200 });
    assert.deepEqual(s.d.history(), s.readings);
  });

  it("shows the pressure in the status in 0.1 kPa steps, a few times per second at most", async () => {
    const s = await connected();
    const before = s.statuses.length;
    s.civet.report(7.94);
    assert.deepEqual(s.d.status().sensor, { pressure: 7.9 }, "the first reading shows at once");
    for (let i = 1; i <= 20; i++) {
      s.clock.advance(100);
      s.civet.report(8 + i);
    }
    // 2 s of changing reports every 100 ms
    const n = s.statuses.length - before;
    assert.ok(n <= 2 + 2000 / STATUS_MIN_MS, `${n} status changes`);
    assert.ok(n >= 5, `${n} status changes`);
    assert.equal(s.readings.length, 21, "every reading still reaches onReading");
    assert.deepEqual(s.d.status().sensor, { pressure: 27 });
    s.clock.advance(50);
    s.civet.report(30);
    assert.deepEqual(s.d.status().sensor, { pressure: 27 }, "too soon after the last change");
    s.clock.advance(STATUS_MIN_MS);
    assert.deepEqual(s.d.status().sensor, { pressure: 30 }, "the latest reading always shows, also when no further one comes");
  });

  it("doesn't emit a status for noise below 0.1 kPa", async () => {
    const s = await connected();
    s.civet.report(5.0);
    const before = s.statuses.length;
    for (const p of [5.01, 5.02, 4.98, 5.04]) {
      s.clock.advance(300);
      s.civet.report(p);
    }
    assert.equal(s.statuses.length, before);
    assert.equal(roundPressure(-0.04), 0);
    assert.ok(Object.is(roundPressure(-0.04), 0), "never -0");
  });

  it("keeps a minute of history", async () => {
    const s = await connected();
    for (let i = 0; i < 700; i++) {
      s.clock.advance(100);
      s.civet.report(i / 100);
    }
    const h = s.d.history();
    assert.ok(h.length <= 601 && h.length >= 599, `${h.length} readings`);
    assert.equal(h.at(-1)!.at - h[0]!.at <= 60_000, true);
  });

  it("shows the reading as unknown when the reports stop, and asks for them again", async () => {
    const s = await connected();
    s.civet.report(7.9);
    s.clock.advance(STALE_MS - 1);
    assert.deepEqual(s.d.status().sensor, { pressure: 7.9 });
    s.clock.advance(1);
    await flush();
    assert.deepEqual(s.d.status().sensor, { pressure: null });
    assert.equal(s.d.reading(), undefined);
    assert.deepEqual(s.civet.sent(), [START, START]);
    s.civet.report(3);
    assert.deepEqual(s.d.status().sensor, { pressure: 3 });
  });

  it("ignores messages that aren't pressure reports", async () => {
    const s = await connected();
    s.civet.rx.notifyText(String.fromCharCode(0x51, 0x01, 0, 0, 0, 0, 0, 0, 0x16, 0x03, 0, 0, 0, 0, 0, 0, 0));
    assert.equal(s.readings.length, 0);
    assert.deepEqual(s.d.status().sensor, { pressure: null });
  });
});

describe("Civet commands", () => {
  it("zeroes the pressure and flips the display back and forth", async () => {
    const s = await connected();
    assert.deepEqual(s.d.actions().map((a) => a.label), ["Zero pressure", "Flip display", "Colour 1 of 6: next"]);
    s.d.actions()[0]!.run();
    s.d.actions()[1]!.run();
    s.d.flipDisplay();
    await flush();
    assert.deepEqual(s.civet.sent(), [START, ZERO, FLIP_3, FLIP_1]);
  });

  it("steps through the indicator colours and remembers the choice", async () => {
    const s = await connected();
    const withColour = (n: number) => [START[0]!, n, ...START.slice(2)];
    s.d.nextColour();
    await flush();
    assert.equal(s.d.colour(), 2);
    assert.deepEqual(s.civet.sent(), [START, withColour(2)]);
    assert.equal(s.d.actions()[2]!.label, "Colour 2 of 6: next");
    for (let i = 0; i < 5; i++) s.d.nextColour();
    await flush();
    assert.equal(s.d.colour(), 1, "after the sixth, the first again");
    assert.equal(s.storage.getItem(COLOUR_KEY), "1");
    // a stored choice is used from the first command on; nonsense falls back to the first colour
    const stored = new MemStorage();
    stored.setItem(COLOUR_KEY, "4");
    assert.deepEqual((await connected({ storage: stored })).civet.sent()[0], withColour(4));
    const bad = new MemStorage();
    bad.setItem(COLOUR_KEY, "9");
    assert.deepEqual((await connected({ storage: bad })).civet.sent()[0], START);
  });

  it("has no actions and sends nothing while not connected", async () => {
    const s = setup();
    assert.deepEqual(s.d.actions(), []);
    s.d.zero();
    s.d.flipDisplay();
    await flush();
    assert.deepEqual(s.civet.sent(), []);
  });

  it("is an input device: nothing to drive, nudge, test, stop or map", async () => {
    const s = await connected();
    s.d.drive({ intensity: 1, balance: 0.5, speed: 1 });
    s.d.drive(null);
    s.d.test();
    s.d.stopNow();
    assert.equal(s.d.nudge(), false);
    await flush();
    assert.deepEqual(s.civet.sent(), [START]);
    assert.equal(s.d.status().connection, "connected", "Stop leaves a sensor reading");
    assert.deepEqual(s.d.mappingTargets(), []);
    assert.deepEqual(s.d.defaultMapping?.([{ id: "stroke", actions: [{ at: 0, pos: 0 }] }]), {});
  });
});

describe("Civet disconnect and reconnect", () => {
  it("stops the reports, then closes the link", async () => {
    const s = await connected();
    s.civet.report(7.9);
    s.d.disconnect();
    assert.deepEqual(s.d.status(), { connection: "disconnected" });
    assert.equal(s.d.reading(), undefined);
    await flush();
    assert.deepEqual(s.civet.sent(), [START, STOP]);
    assert.equal(s.civet.dev.gatt.connected, false);
    assert.equal(s.ctx.claims.isClaimed("civet-1"), false);
    assert.equal(s.clock.pending, 0, "no timers left behind");
    s.civet.report(9);
    assert.equal(s.readings.length, 1, "late reports are dropped");
  });

  it("closes the link even when the stop command never finishes", async () => {
    const s = await connected();
    s.civet.tx.manual = true;
    s.d.disconnect();
    await flush();
    assert.equal(s.civet.dev.gatt.connected, true);
    s.clock.advance(500);
    await flush();
    assert.equal(s.civet.dev.gatt.connected, false);
  });

  it("a disconnect while connecting drops the attempt and closes what still comes up", async () => {
    const s = setup();
    let finish: (v: BluetoothRemoteGATTServer) => void = () => undefined;
    const gatt = s.civet.dev.gatt;
    gatt.connect = () =>
      new Promise<BluetoothRemoteGATTServer>((resolve) => {
        finish = (v) => {
          gatt.connected = true;
          resolve(v);
        };
      });
    const p = s.d.connect();
    await flush();
    assert.equal(s.d.status().connection, "connecting");
    s.d.disconnect();
    assert.equal(s.d.status().connection, "disconnected");
    finish(gatt);
    await p;
    await flush();
    assert.equal(s.d.status().connection, "disconnected");
    assert.equal(gatt.connected, false);
    assert.deepEqual(s.civet.sent(), []);
  });

  it("says when the link drops, and resume() brings the same sensor back without a picker", async () => {
    const s = await connected();
    s.civet.report(7.9);
    s.civet.dev.gatt.drop();
    assert.deepEqual(s.d.status(), { connection: "error", message: MSG_GONE });
    assert.equal(s.d.reading(), undefined);
    await s.d.resume();
    await flush();
    assert.equal(s.d.status().connection, "connected");
    assert.equal(s.d.status().message, undefined);
    assert.equal(s.bt.requests.length, 1, "no second picker");
    assert.deepEqual(s.civet.sent(), [START, START]);
    s.civet.report(4);
    assert.deepEqual(s.d.status().sensor, { pressure: 4 });
  });

  it("keeps saying it is reconnecting while the sensor stays away", async () => {
    const s = await connected();
    s.civet.dev.gatt.drop();
    s.civet.dev.gatt.connectError = domError("NetworkError", "Bluetooth Device is no longer in range.");
    await s.d.resume();
    assert.deepEqual(s.d.status(), { connection: "disconnected", message: MSG_GONE });
    s.d.disconnect();
    assert.deepEqual(s.d.status(), { connection: "disconnected" });
  });

  it("resume() does nothing without a remembered sensor, and never opens a picker", async () => {
    const s = setup();
    s.bt.granted.push(s.civet.dev);
    await s.d.resume();
    assert.equal(s.d.status().connection, "disconnected");
    assert.equal(s.bt.requests.length, 0);
    assert.equal(s.civet.dev.gatt.connects, 0);
  });

  it("resume() on a later visit reconnects the remembered sensor", async () => {
    const storage = new MemStorage();
    storage.setItem(DEVICE_KEY, "civet-1");
    const s = setup({ storage });
    s.bt.granted.push(s.civet.dev);
    assert.equal(s.d.id, "civet-1");
    await s.d.resume();
    assert.equal(s.d.status().connection, "connected");
    assert.equal(s.bt.requests.length, 0);
  });

  it("forget() drops the remembered sensor", async () => {
    const s = await connected();
    s.d.disconnect();
    s.d.forget();
    assert.equal(s.storage.getItem(DEVICE_KEY), null);
    assert.equal(s.d.id, "civet");
  });
});

describe("several Civets", () => {
  it("each instance remembers its own sensor and never takes one another holds", async () => {
    const clock = new FakeClock();
    const claims = createClaimRegistry((id) => (id === "civet" ? "Front" : "Back"));
    const storage = new MemStorage();
    const a = fakeCivet({ id: "civet-A" });
    const b = fakeCivet({ id: "civet-B" });
    const one = createCivetDevice(fakeContext({}, clock, { instance: { id: "civet", name: "Front", ordinal: 1 }, claims }).ctx, {
      bluetooth: new FakeBluetooth(a.dev),
      storage,
      log: QUIET,
    });
    const btTwo = new FakeBluetooth(a.dev);
    const two = createCivetDevice(fakeContext({}, clock, { instance: { id: "civet:2", name: "Back", ordinal: 2 }, claims }).ctx, {
      bluetooth: btTwo,
      storage,
      log: QUIET,
    });
    assert.equal(two.id, "civet:2");
    await one.connect();
    a.dev.gatt.connected = false; // even a link that looks free: the claim decides
    await two.connect();
    assert.equal(two.status().connection, "error");
    assert.match(two.status().message ?? "", /Already connected as "Front"/);
    btTwo.requestResult = b.dev;
    await two.connect();
    assert.equal(two.status().connection, "connected");
    assert.equal(storage.getItem(DEVICE_KEY), "civet-A");
    assert.equal(storage.getItem(`${DEVICE_KEY}.civet:2`), "civet-B");
    assert.equal(claims.holder("civet-B"), "civet:2");
    two.dispose();
    assert.equal(claims.isClaimed("civet-B"), false);
    assert.equal(b.dev.gatt.connected, false);
  });
});
