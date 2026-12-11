import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createBleStroker, mappedPoints, POSITION_TARGET, TEST_STROKE_MS } from "../../src/blestroker/device.ts";
import { firstAfter, IDLE, nextMove, positionAt, type Point } from "../../src/blestroker/planner.ts";
import {
  BLE_STROKER_PROTOCOLS,
  HANDY,
  handyLinearCmd,
  KIIROO_STROKER,
  kiirooSpeed,
  SERVEU,
  serveuSpeed,
  VORZE_PISTON,
  vorzeSpeed,
  type BleStrokerProtocol,
} from "../../src/blestroker/protocols.ts";
import { DEFAULT_DRIVER_INFO } from "../../src/devices/registry.ts";
import type { DeviceProgram, PlaybackClock, PlaybackEvent } from "../../src/devices/types.ts";
import { FakeBluetooth, FakeCharacteristic, FakeDevice, FakeService, MemStorage, props } from "../fakes/bluetooth.ts";
import { FakeClock, flush } from "../fakes/clock.ts";
import { fakeContext } from "../fakes/context.ts";

const bytesOf = (cmd: string) => [...cmd].map((c) => c.charCodeAt(0));
const mv = (p: BleStrokerProtocol<any>, name: string | undefined, to: number, ms: number, from: number) =>
  p.move(to, ms, from, p.variant(name)).map((w) => [...w.bytes]);

/** reads a protobuf varint at i: [value, next index] */
function readVarint(b: number[], i: number): [number, number] {
  let v = 0;
  let mul = 1;
  for (;;) {
    const x = b[i++]!;
    v += (x & 0x7f) * mul;
    if (x < 0x80) return [v, i];
    mul *= 128;
  }
}
/** the fields of a protobuf message: field number -> raw values (varint numbers or byte arrays) */
function decode(b: number[]): Map<number, (number | number[])[]> {
  const out = new Map<number, (number | number[])[]>();
  let i = 0;
  while (i < b.length) {
    const [tag, j] = readVarint(b, i);
    i = j;
    const no = Math.floor(tag / 8);
    const wire = tag & 7;
    let val: number | number[];
    if (wire === 0) [val, i] = readVarint(b, i);
    else if (wire === 1) {
      val = b.slice(i, i + 8);
      i += 8;
    } else {
      const [len, k] = readVarint(b, i);
      val = b.slice(k, k + len);
      i = k + len;
    }
    out.set(no, [...(out.get(no) ?? []), val]);
  }
  return out;
}

describe("stroker protocols", () => {
  it("each family is its own kind with a driver label", () => {
    const kinds = BLE_STROKER_PROTOCOLS.map((p) => p.kind);
    assert.equal(new Set(kinds).size, kinds.length);
    for (const p of BLE_STROKER_PROTOCOLS) {
      assert.equal(DEFAULT_DRIVER_INFO[p.kind].label, p.label);
      assert.ok(p.minIntervalMs >= 50);
      // no move when there is nowhere to go
      assert.deepEqual(p.move(0.5, 300, 0.5, p.variant(undefined)), []);
    }
  });

  it("Kiiroo: speed from distance and time, 2.1 and 2.0 commands", () => {
    assert.equal(kiirooSpeed(0, 1), 0);
    assert.equal(kiirooSpeed(99, 0.5), 40);
    assert.equal(kiirooSpeed(99, 0.01), 99);
    assert.deepEqual(mv(KIIROO_STROKER, "KEON", 1, 500, 0), [[3, 0, 40, 99]]);
    // 2.1 never goes slower than 6
    assert.deepEqual(mv(KIIROO_STROKER, "KEON", 0.1, 5000, 0), [[3, 0, 6, 10]]);
    assert.deepEqual(mv(KIIROO_STROKER, "Onyx2", 1, 500, 0), [[99, 40]]);
    const init21 = KIIROO_STROKER.init!(KIIROO_STROKER.variant("KEON"));
    assert.equal(init21.length, 2);
    const init20 = KIIROO_STROKER.init!(KIIROO_STROKER.variant("Onyx2"));
    assert.equal(init20[0]!.char, "88f80583-0000-01e6-aace-0002a5d5c51b");
    assert.deepEqual(KIIROO_STROKER.init!(KIIROO_STROKER.variant("Titan1.1")), []);
  });

  it("The Handy: a handyplug LinearCmd with the position as a double", () => {
    const b = [...handyLinearCmd(0.25, 480)];
    const payload = decode(b);
    const message = decode(payload.get(1)![0] as number[]);
    const linear = decode(message.get(403)![0] as number[]);
    assert.equal(linear.get(1)![0], 2);
    assert.equal(linear.get(2)![0], 0);
    const vector = decode(linear.get(3)![0] as number[]);
    assert.equal(vector.get(1)![0], 0);
    assert.equal(vector.get(2)![0], 480);
    const pos = new Float64Array(Uint8Array.from(vector.get(3)![0] as number[]).buffer)[0];
    assert.equal(pos, 0.25);
    assert.deepEqual(mv(HANDY, "The Handy", 0.25, 480, 1), [b]);
  });

  it("Vorze Piston and ServeU", () => {
    assert.equal(vorzeSpeed(100, 0.5), Math.floor(Math.pow(500 / 6658, -1.21)));
    assert.deepEqual(mv(VORZE_PISTON, "VorzePiston", 1, 500, 0), [[3, 200, vorzeSpeed(100, 0.5)]]);
    assert.equal(serveuSpeed(100, 1), 37);
    assert.equal(serveuSpeed(20, 1), 10);
    assert.deepEqual(mv(SERVEU, "ServeU", 1, 1000, 0), [[1, 100, 37]]);
  });
});

describe("planner", () => {
  const pts: Point[] = [
    { at: 0, pos: 0 },
    { at: 500, pos: 1 },
    { at: 1000, pos: 0 },
    { at: 1100, pos: 1 },
  ];

  it("finds the next point and the position between points", () => {
    assert.equal(firstAfter(pts, -1), 0);
    assert.equal(firstAfter(pts, 0), 1);
    assert.equal(firstAfter(pts, 499), 1);
    assert.equal(firstAfter(pts, 2000), 4);
    assert.equal(positionAt(pts, 250), 0.5);
    assert.equal(positionAt(pts, 5000), 1);
  });

  it("aims at the next point once, with the time left in real ms", () => {
    const m = nextMove(pts, 100, 0, 1, IDLE, 100)!;
    assert.deepEqual(m, { to: 1, ms: 400, at: 500 });
    assert.equal(nextMove(pts, 200, 200, 1, { headingAt: 500, sentAt: 0 }, 100), undefined);
    // the video runs at half speed: the move takes twice as long
    assert.equal(nextMove(pts, 100, 0, 0.5, IDLE, 100)!.ms, 800);
    assert.equal(nextMove(pts, 1200, 0, 1, IDLE, 100), undefined);
  });

  it("keeps moves minIntervalMs apart", () => {
    assert.equal(nextMove(pts, 1001, 1050, 1, { headingAt: 1000, sentAt: 1000 }, 100), undefined);
    assert.deepEqual(nextMove(pts, 1051, 1100, 1, { headingAt: 1000, sentAt: 1000 }, 100), { to: 1, ms: 49, at: 1100 });
  });
});

/** a playback clock on the fake clock: script time runs while playing */
class TestClock implements PlaybackClock {
  private base = 0;
  private since = 0;
  private on = false;
  private ls = new Set<(e: PlaybackEvent) => void>();
  private clock: FakeClock;
  constructor(clock: FakeClock) {
    this.clock = clock;
  }
  scriptMs() {
    return this.on ? this.base + (this.clock.t - this.since) : this.base;
  }
  playing() {
    return this.on;
  }
  onChange(cb: (e: PlaybackEvent) => void) {
    this.ls.add(cb);
    return () => void this.ls.delete(cb);
  }
  play() {
    this.since = this.clock.t;
    this.on = true;
    for (const cb of this.ls) cb("play");
  }
  pause() {
    this.base = this.scriptMs();
    this.on = false;
    for (const cb of this.ls) cb("pause");
  }
}

function setupStroker(p: BleStrokerProtocol<any>, name: string) {
  const f = fakeContext();
  const tx = new FakeCharacteristic(p.tx![0]!, props({ write: true, writeWithoutResponse: true }));
  const dev = new FakeDevice("st-1", name, [new FakeService(p.services[0]!, [tx])]);
  const bt = new FakeBluetooth(dev);
  const s = createBleStroker(p, f.ctx, { linkOptions: { bluetooth: bt, storage: new MemStorage() } });
  const clock = new TestClock(f.clock);
  const program: DeviceProgram = {
    sceneId: "1",
    clock,
    channels: [
      {
        id: "stroke",
        actions: [
          { at: 0, pos: 0 },
          { at: 500, pos: 100 },
          { at: 1000, pos: 0 },
          { at: 1500, pos: 100 },
        ],
      },
    ],
    mapping: { stroke: { target: POSITION_TARGET, min: 10, max: 90 } },
    gain: () => 1,
  };
  const step = async (ms: number) => {
    for (let i = 0; i < ms; i += 10) {
      f.clock.advance(10);
      await flush();
    }
  };
  return { ...f, tx, dev, s, clock, program, step };
}

describe("BLE stroker device", () => {
  it("maps the stroke to position by default and applies the mapping's range", () => {
    const { s, program } = setupStroker(HANDY, "The Handy");
    assert.deepEqual(s.defaultMapping!(program.channels), { stroke: { target: POSITION_TARGET } });
    const pts = mappedPoints(program);
    assert.equal(pts[0]!.pos, 0.1);
    assert.equal(pts[1]!.pos, 0.9);
    assert.equal(s.selfTimed, true);
    assert.deepEqual(s.mappingTargets!().map((t) => t.id), [POSITION_TARGET]);
  });

  it("sends one move per script point while playing, and holds on pause", async () => {
    const { s, tx, clock, program, step } = setupStroker(VORZE_PISTON, "VorzePiston");
    await s.connect();
    await flush();
    s.setProgram(program);
    clock.play();
    await step(1200);
    const moves = tx.writes.map((w) => bytesOf(w.cmd));
    // to 0.9 (point at 500), to 0.1 (1000), to 0.9 (1500)
    assert.deepEqual(
      moves.map((m) => m[1]),
      [180, 20, 180],
    );
    clock.pause();
    await flush();
    const held = bytesOf(tx.writes.at(-1)!.cmd);
    assert.equal(tx.writes.length, 4);
    // the hold goes to where the toy is: between 0.1 and 0.9
    assert.ok(held[1]! > 20 && held[1]! < 180);
    await step(500);
    assert.equal(tx.writes.length, 4);
    s.dispose!();
  });

  it("Test strokes up and down", async () => {
    const { s, tx, step } = setupStroker(SERVEU, "ServeU");
    await s.connect();
    await flush();
    s.test();
    await step(TEST_STROKE_MS * 2 + 300);
    assert.deepEqual(
      tx.writes.map((w) => bytesOf(w.cmd)[1]),
      [100, 0],
    );
    s.dispose!();
  });

  it("ignores DriveFrames and has no nudge", async () => {
    const { s, tx } = setupStroker(HANDY, "The Handy");
    await s.connect();
    s.drive({ intensity: 1, balance: 0.5, speed: 1 });
    await flush();
    assert.equal(tx.writes.length, 0);
    assert.equal(s.nudge(), false);
    assert.equal(s.status().connection, "connected");
    assert.equal(s.id, "st-1");
    s.dispose!();
  });
});
