import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createBleVibeDevice, deviceKey, msgNotChosen, writeTo } from "../../src/blevibe/device.ts";
import { BATTERY_LEVEL, BATTERY_SERVICE, SVAKOM, VIBRATISSIMO, WEVIBE, type BleVibeProtocol } from "../../src/blevibe/protocols.ts";
import { createBleVibeToy, vibeFraction } from "../../src/blevibe/toy.ts";
import { domError, FakeBluetooth, FakeCharacteristic, FakeDevice, FakeService, MemStorage, props } from "../fakes/bluetooth.ts";
import { FakeClock, flush } from "../fakes/clock.ts";
import { fakeContext } from "../fakes/context.ts";

const bytesOf = (cmd: string) => [...cmd].map((c) => c.charCodeAt(0));

class BatteryChar extends FakeCharacteristic {
  pct = 64;
  override async readValue(): Promise<DataView> {
    return new DataView(Uint8Array.of(this.pct).buffer);
  }
}

/** a fake toy of a family: its command service with TX (plus any extra characteristics), and a battery */
function fakeVibe(p: BleVibeProtocol<any>, name: string, extra: string[] = []) {
  const txUuid = p.tx?.[0] ?? "f000c000-0451-4000-b000-000000000000";
  const tx = new FakeCharacteristic(txUuid, props({ write: true, writeWithoutResponse: true }));
  const others = extra.map((u) => new FakeCharacteristic(u, props({ write: true })));
  const bat = new BatteryChar(BATTERY_LEVEL, props({ read: true }));
  const dev = new FakeDevice("bt-1", name, [new FakeService(p.services[0]!, [tx, ...others]), new FakeService(BATTERY_SERVICE, [bat])]);
  return { tx, others, bat, dev };
}

function setup(p: BleVibeProtocol<any>, name: string, extra: string[] = []) {
  const clock = new FakeClock();
  const toy = fakeVibe(p, name, extra);
  toy.tx.clock = clock;
  const bt = new FakeBluetooth(toy.dev);
  const storage = new MemStorage();
  const dev = createBleVibeDevice({ protocol: p, bluetooth: bt, now: clock.now, timers: clock, storage });
  const settle = async () => {
    await flush();
    clock.advance(150);
    await flush();
  };
  return { clock, toy, bt, storage, dev, settle };
}

describe("createBleVibeDevice", () => {
  it("picks by name, finds TX, reads the battery and starts at 0", async () => {
    const s = setup(WEVIBE, "Sync");
    await s.dev.connect();
    await s.settle();
    const req = s.bt.requests[0]!;
    assert.ok(req.filters!.some((f) => f.name === "Sync"));
    assert.ok(req.optionalServices!.includes(BATTERY_SERVICE));
    assert.equal(s.storage.getItem(deviceKey(WEVIBE)), "bt-1");
    const st = s.dev.status();
    assert.equal(st.connection, "connected");
    assert.equal(st.device, "Sync");
    assert.equal(st.battery, 64);
    assert.equal(st.level, 0);
    assert.deepEqual(s.toy.tx.writes.map((w) => bytesOf(w.cmd)), [[0x0f, 0, 0, 0, 0, 0, 0, 0]]);
  });

  it("sends levels on the model's scale, only changes", async () => {
    const s = setup(WEVIBE, "Sync");
    await s.dev.connect();
    await s.settle();
    s.dev.setLevel(1);
    await s.settle();
    s.dev.setLevel(1);
    await s.settle();
    s.dev.setLevel(0.5);
    await s.settle();
    assert.deepEqual(
      s.toy.tx.writes.map((w) => bytesOf(w.cmd)[3]),
      [0, 15, 8],
    );
    assert.equal(s.dev.status().level, 8 / 15);
  });

  it("writes a family's start command to its own characteristic", async () => {
    const mode = "00001524-1212-efde-1523-785feabcd123";
    const s = setup(VIBRATISSIMO, "Vibratissimo Pocket", [mode]);
    await s.dev.connect();
    await s.settle();
    assert.deepEqual(s.toy.others[0]!.writes.map((w) => bytesOf(w.cmd)), [[3, 0]]);
    assert.deepEqual(s.toy.tx.writes.map((w) => bytesOf(w.cmd)), [[0, 0]]);
  });

  it("resends the level every keepAliveMs for toys that stop on their own", async () => {
    const s = setup(SVAKOM, "Emma NEO");
    await s.dev.connect();
    await s.settle();
    s.dev.setLevel(1);
    await s.settle();
    const before = s.toy.tx.writes.length;
    s.clock.advance(1000);
    await s.settle();
    assert.equal(s.toy.tx.writes.length, before + 1);
    assert.deepEqual(bytesOf(s.toy.tx.writes.at(-1)!.cmd), [0x55, 4, 3, 0, 1, 19]);
  });

  it("sends 0 on disconnect and closes the link", async () => {
    const s = setup(WEVIBE, "Sync");
    await s.dev.connect();
    await s.settle();
    s.dev.setLevel(1);
    await s.settle();
    await s.dev.disconnect();
    assert.deepEqual(bytesOf(s.toy.tx.writes.at(-1)!.cmd), [0x0f, 0, 0, 0, 0, 0, 0, 0]);
    assert.equal(s.toy.dev.gatt.connected, false);
    assert.equal(s.dev.status().connection, "disconnected");
  });

  it("explains a cancelled picker with the family's app", async () => {
    const clock = new FakeClock();
    const bt = new FakeBluetooth(domError("NotFoundError", "User cancelled the requestDevice() chooser."));
    const dev = createBleVibeDevice({ protocol: WEVIBE, bluetooth: bt, now: clock.now, timers: clock, storage: null });
    await dev.connect();
    assert.equal(dev.status().connection, "error");
    assert.equal(dev.status().message, msgNotChosen(WEVIBE));
  });

  it("resume() reconnects a granted toy without the picker", async () => {
    const s = setup(WEVIBE, "Sync");
    s.bt.granted.push(s.toy.dev);
    await s.dev.resume();
    await s.settle();
    assert.equal(s.bt.requests.length, 0);
    assert.equal(s.dev.status().connection, "connected");
  });
});

describe("writeTo", () => {
  it("prefers with response when asked and the characteristic can", async () => {
    const ch = new FakeCharacteristic("ffe1", props({ write: true, writeWithoutResponse: true }));
    await writeTo(ch, Uint8Array.of(1), true);
    await writeTo(ch, Uint8Array.of(2), false);
    await writeTo(ch, Uint8Array.of(3));
    assert.deepEqual(ch.writes.map((w) => w.how), ["withResponse", "withoutResponse", "withoutResponse"]);
    const only = new FakeCharacteristic("ffe2", props({ writeWithoutResponse: true }));
    await writeTo(only, Uint8Array.of(1), true);
    assert.equal(only.writes[0]!.how, "withoutResponse");
  });
});

describe("BLE vibe ToyDevice", () => {
  it("vibeFraction follows the Lovense rule on a 0..1 scale", () => {
    assert.equal(vibeFraction(1, { strength: 100, minLevel: 0 }), 1);
    assert.equal(vibeFraction(0.5, { strength: 50, minLevel: 0 }), 0.25);
    assert.equal(vibeFraction(0.004, { strength: 100, minLevel: 0 }), 0);
    assert.equal(vibeFraction(0.05, { strength: 100, minLevel: 4 }), 0.2);
    assert.equal(vibeFraction(0.05, { strength: 100, minLevel: 4, gain: 0.1 }), 0.1);
    assert.equal(vibeFraction(0.5, { strength: 0, minLevel: 4 }), 0);
  });

  it("drives the toy from frames, Strength capping", async () => {
    const f = fakeContext({ strength: 50 });
    const toy = fakeVibe(WEVIBE, "Sync");
    const device = createBleVibeDevice({
      protocol: WEVIBE,
      bluetooth: new FakeBluetooth(toy.dev),
      now: f.clock.now,
      timers: f.clock,
      storage: new MemStorage(),
    });
    const t = createBleVibeToy(WEVIBE, f.ctx, { device });
    assert.equal(t.kind, "wevibe");
    assert.equal(t.id, "wevibe");
    await t.connect();
    t.drive({ intensity: 1, balance: 0.5, speed: 0 });
    await flush();
    f.clock.advance(150);
    await flush();
    assert.equal(t.id, "bt-1");
    assert.equal(t.status().output?.a, 8 / 15);
    assert.deepEqual(bytesOf(toy.tx.writes.at(-1)!.cmd).slice(0, 4), [0x0f, 3, 0, 8]);
    t.stopNow();
    await flush();
    assert.deepEqual(bytesOf(toy.tx.writes.at(-1)!.cmd), [0x0f, 0, 0, 0, 0, 0, 0, 0]);
    assert.equal(t.nudge(), false);
    t.dispose?.();
  });
});
