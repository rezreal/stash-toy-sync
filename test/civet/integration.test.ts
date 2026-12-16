// The Civet inside Toy Sync: the manager labels and passes on its readings,
// the hook publishes them ("toysync:sensor", and in "toysync:status" without
// flooding it), a dropped link is retried, the pages treat it as an input
// device, and the Coyote 3.0 driver never takes it for a Coyote.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createCivetDevice } from "../../src/civet/device.ts";
import { pressureRange, traceScale } from "../../src/civet/trace.ts";
import { createCoyoteV3, MSG_V3_IS_CIVET } from "../../src/coyote/v3.ts";
import { createDeviceManager, type SensorEvent } from "../../src/devices/manager.ts";
import { createDriverRegistry, DEFAULT_DRIVER_INFO } from "../../src/devices/registry.ts";
import { isSensor, pressureText, sensorText } from "../../src/devices/sensor.ts";
import { installHook, LEVEL_EVENT_MIN_MS, SENSOR_EVENT, stableToySyncKey, STATUS_EVENT, type HookWindow, type ToySyncStatus } from "../../src/hook.ts";
import { deviceDefaults, deviceMapping } from "../../src/mapping/effective.ts";
import { liveEntries, shouldRender } from "../../src/player/view.ts";
import { navDot, targetsFor } from "../../src/scene/view.ts";
import { createSyncEngine } from "../../src/sync/engine.ts";
import { createGainCombiner } from "../../src/sync/gain.ts";
import { createNudgeLimiter } from "../../src/sync/nudge.ts";
import { fakeCoyote3 } from "../coyote/fakes.ts";
import { FakeBluetooth, MemStorage } from "../fakes/bluetooth.ts";
import { FakeClock, flush } from "../fakes/clock.ts";
import { fakeContext } from "../fakes/context.ts";
import { FakeDevice } from "../fakes/device.ts";
import { fakeCivet, START } from "./fakes.ts";

const QUIET = { warn() {}, info() {} };

function rig() {
  const clock = new FakeClock();
  const civet = fakeCivet();
  const bt = new FakeBluetooth(civet.dev);
  const btStorage = new MemStorage();
  const registry = createDriverRegistry();
  const toy = new FakeDevice("coyote-v3", "c-1");
  registry.register("coyote-v3", () => toy);
  registry.register("civet", (ctx) => createCivetDevice(ctx, { bluetooth: bt, storage: btStorage, log: QUIET }));
  const { ctx } = fakeContext({}, clock);
  const manager = createDeviceManager({ context: ctx, registry, timers: clock, storage: null });
  const gains = createGainCombiner();
  const engine = createSyncEngine({ output: { drive: (f) => manager.driveAll(f) }, gain: () => gains.gain(), now: clock.now, timers: clock });
  const nudges = createNudgeLimiter(clock.now);
  const win = new EventTarget() as HookWindow;
  const sensorEvents: SensorEvent[] = [];
  win.addEventListener(SENSOR_EVENT, (e) => sensorEvents.push((e as CustomEvent<SensorEvent>).detail));
  const statuses: ToySyncStatus[] = [];
  win.addEventListener(STATUS_EVENT, (e) => statuses.push((e as CustomEvent<ToySyncStatus>).detail));
  const uninstall = installHook(win, { manager, engine, gains, nudges, sceneOpen: () => true, timers: clock, now: clock.now });
  return { clock, civet, bt, registry, toy, manager, win, sensorEvents, statuses, uninstall };
}

describe("the Civet in the device manager and the hook", () => {
  it("is a device like the others, by its default name", async () => {
    const r = rig();
    assert.deepEqual(r.manager.kinds(), ["coyote-v3", "civet"]);
    assert.equal(r.manager.instance("civet")!.name, DEFAULT_DRIVER_INFO.civet.label);
    await r.manager.connect("civet");
    await flush();
    const entry = r.manager.statuses().find((e) => e.kind === "civet")!;
    assert.equal(entry.instanceId, "civet");
    assert.equal(entry.id, "civet-1");
    assert.deepEqual(entry.status.sensor, { pressure: null });
  });

  it("passes every reading on with the instance it came from, and as a toysync:sensor event", async () => {
    const r = rig();
    const seen: SensorEvent[] = [];
    r.manager.onReading((e) => seen.push(e));
    await r.manager.connect("civet");
    await flush();
    r.manager.renameInstance("civet", "Plug");
    r.clock.advance(100);
    r.civet.report(7.9);
    r.clock.advance(100);
    r.civet.report(8.25);
    const expected = [
      { instanceId: "civet", name: "Plug", kind: "civet", pressure: 7.9, at: 100 },
      { instanceId: "civet", name: "Plug", kind: "civet", pressure: 8.25, at: 200 },
    ];
    assert.deepEqual(seen, expected);
    assert.deepEqual(r.sensorEvents, expected);
    r.uninstall();
    r.clock.advance(100);
    r.civet.report(9);
    assert.equal(r.sensorEvents.length, 2, "no events after the hook is uninstalled");
  });

  it("carries the pressure in toysync:status, at the pace of the output meters", async () => {
    const r = rig();
    await r.manager.connect("civet");
    await flush();
    const before = r.statuses.length;
    for (let i = 1; i <= 20; i++) {
      r.clock.advance(100);
      r.civet.report(i);
    }
    r.clock.advance(LEVEL_EVENT_MIN_MS);
    const n = r.statuses.length - before;
    // 2 s of readings: at most 5 status events per second
    assert.ok(n <= 11, `${n} status events`);
    const last = r.statuses.at(-1)!.devices.find((d) => d.kind === "civet")!;
    assert.deepEqual(last.status.sensor, { pressure: 20 });
    const st = r.win.stashToySync!.status();
    assert.equal(stableToySyncKey(st).includes("sensor"), false, "a new reading alone isn't a status change");
  });

  it("is left out when frames, nudges and stops go to the devices", async () => {
    const r = rig();
    await r.manager.connect("civet");
    await flush();
    r.manager.driveAll({ intensity: 1, balance: 0.5, speed: 0 });
    r.toy.setStatus({ connection: "connected" });
    assert.equal(r.manager.nudgeAll(), 1, "only the e-stim device nudged");
    r.manager.stopAll();
    await flush();
    assert.deepEqual(r.civet.sent(), [START]);
    assert.equal(r.manager.device("civet")!.status().connection, "connected");
  });

  it("is retried by the manager after a dropped link", async () => {
    const r = rig();
    await r.manager.connect("civet");
    await flush();
    r.civet.dev.gatt.drop();
    assert.equal(r.manager.device("civet")!.status().connection, "error");
    r.clock.advance(1000);
    await flush();
    assert.equal(r.manager.device("civet")!.status().connection, "connected");
    assert.equal(r.bt.requests.length, 1);
    r.civet.dev.gatt.drop();
    r.manager.disconnect("civet");
    r.clock.advance(60_000);
    await flush();
    assert.equal(r.manager.device("civet")!.status().connection, "disconnected", "Disconnect ends the retries");
  });

  it("removing an extra Civet disconnects and forgets it", async () => {
    const r = rig();
    const extra = r.manager.addInstance("civet")!;
    assert.equal(extra.instanceId, "civet:2");
    assert.equal(extra.name, "DG-Lab Civet 2");
    await r.manager.connect("civet:2");
    await flush();
    assert.equal(r.manager.device("civet:2")!.status().connection, "connected");
    assert.equal(r.manager.removeInstance("civet:2"), true);
    await flush();
    assert.equal(r.civet.dev.gatt.connected, false);
    r.civet.report(5);
    assert.equal(r.sensorEvents.length, 0);
  });
});

describe("the Civet in the pages", () => {
  it("formats a reading", () => {
    assert.equal(pressureText(7.94), "7.9 kPa");
    assert.equal(pressureText(17), "17.0 kPa");
    assert.equal(pressureText(-0.04), "0.0 kPa");
    assert.equal(pressureText(null), "– kPa");
    assert.equal(sensorText({ connection: "connected", sensor: { pressure: 3.21 } }), "3.2 kPa");
    assert.equal(sensorText({ connection: "connected", sensor: { pressure: null } }), "– kPa");
    assert.equal(sensorText({ connection: "connected", output: { a: 1 } }), undefined);
  });

  it("has nothing to map", () => {
    const d = createCivetDevice(fakeContext().ctx, { bluetooth: undefined, storage: null, log: QUIET });
    const channels = [{ id: "stroke", actions: [{ at: 0, pos: 0 }, { at: 1000, pos: 100 }] }];
    assert.equal(isSensor(d), true);
    assert.equal(isSensor(new FakeDevice("coyote-v3")), false);
    assert.deepEqual(targetsFor(d), []);
    assert.deepEqual(deviceDefaults(d, channels, ""), {});
    assert.equal(deviceMapping(d, channels, undefined, "").stroke!.target, "off");
  });

  it("counts as connected for the bar and the navbar dot, never as outputting", () => {
    const entries = [{ instanceId: "civet", name: "Civet", kind: "civet" as const, id: "x", added: true, status: { connection: "connected" as const, sensor: { pressure: 30 } } }];
    assert.equal(shouldRender(false, entries), true);
    assert.equal(liveEntries(entries).length, 1);
    assert.equal(navDot(entries.map((e) => e.status)), "connected");
  });

  it("scales the trace to what the pressure did", () => {
    assert.equal(pressureRange([]), undefined);
    assert.deepEqual(pressureRange([{ pressure: 3, at: 0 }, { pressure: -1, at: 1 }, { pressure: 8.5, at: 2 }]), { min: -1, max: 8.5 });
    assert.deepEqual(traceScale({ min: -1, max: 8.5 }), { lo: -1, span: 9.5 });
    assert.deepEqual(traceScale({ min: 5, max: 5.2 }), { lo: 4.1, span: 2 }, "noise doesn't fill the height");
  });
});

describe("Coyote 3.0 next to a Civet", () => {
  // the sensor's name starts like a Coyote 3.0's and it has the same service UUIDs
  function coyoteWith(name: string) {
    const f = fakeContext();
    const dev = fakeCoyote3({ name });
    const bt = new FakeBluetooth(dev.dev);
    const storage = new MemStorage();
    const d = createCoyoteV3(f.ctx, { bluetooth: bt, storage, worker: null, pageEvents: null });
    return { ...f, dev, bt, storage, d };
  }

  it("refuses a picked Civet, sends it nothing and doesn't remember it", async () => {
    const s = coyoteWith("47L124000");
    await s.d.connect();
    await flush();
    assert.equal(s.d.status().connection, "error");
    assert.equal(s.d.status().message, MSG_V3_IS_CIVET);
    assert.deepEqual(s.dev.tx.writes, []);
    assert.equal(s.storage.getItem("toysync.coyote-v3.device"), null);
  });

  it("doesn't reconnect a granted Civet by its name", async () => {
    const s = coyoteWith("47L124000");
    s.bt.granted.push(s.dev.dev);
    await s.d.resume();
    await flush();
    assert.equal(s.d.status().connection, "disconnected");
    assert.equal(s.dev.dev.gatt.connects, 0);
  });

  it("still finds its own Coyote by name while a Civet is granted too", async () => {
    const s = coyoteWith("47L121000");
    s.bt.granted.push(fakeCivet().dev, s.dev.dev);
    await s.d.resume();
    await flush();
    assert.equal(s.d.status().connection, "connected");
    assert.equal(s.bt.requests.length, 0);
  });
});
