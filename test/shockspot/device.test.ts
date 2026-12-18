// The Shockspot driver against an emulated controller on a fake serial port.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { PlaybackClock, PlaybackEvent } from "../../src/devices/types.ts";
import { createShockspot, MSG_NO_ANSWER, MSG_NO_HOLD, PORT_KEY, SETTINGS_KEY, type ShockspotDevice } from "../../src/shockspot/device.ts";
import {
  COIL_ALARM_RESET,
  COIL_BRAKE_RELEASE,
  COIL_DECEL_STOP,
  COIL_HOME,
  COIL_MODBUS,
  COIL_SERVO,
  crc16,
  DSS1_HEND,
  DSS1_PEND,
  DSS1_SV,
} from "../../src/shockspot/modbus.ts";
import type { SerialLike, SerialPortInfo, SerialPortLike } from "../../src/tcode/serial.d.ts";
import { MemStorage } from "../fakes/bluetooth.ts";
import { FakeClock, flush } from "../fakes/clock.ts";
import { fakeContext } from "../fakes/context.ts";
import { fakeProgram } from "../fakes/playback.ts";

function withCrc(bytes: number[]): Uint8Array {
  const out = new Uint8Array(bytes.length + 2);
  out.set(bytes);
  const c = crc16(out, bytes.length);
  out[bytes.length] = c & 0xff;
  out[bytes.length + 1] = c >>> 8;
  return out;
}

/** a controller behind a USB adapter: answers Modbus, moves instantly, springs back past a wall */
class FakeMachine implements SerialPortLike {
  readable: ReadableStream<Uint8Array> | null = null;
  writable: WritableStream<Uint8Array> | null = null;
  silent = false;
  positionMm = 37;
  homed = true;
  servo = false;
  brakeReleased = false;
  alarm = 0;
  modbus = false;
  /** where the machine touches something (springs back to it when let go past it) */
  wallMm = Infinity;
  coils: [number, boolean][] = [];
  moves: { mm: number; speed: number; accel: number }[] = [];
  private out?: ReadableStreamDefaultController<Uint8Array>;

  getInfo(): SerialPortInfo {
    return { usbVendorId: 0x1a86, usbProductId: 0x7523 };
  }
  async open(): Promise<void> {
    this.readable = new ReadableStream<Uint8Array>({ start: (c) => void (this.out = c) });
    this.writable = new WritableStream<Uint8Array>({ write: (chunk) => this.onFrame(chunk) });
  }
  async close(): Promise<void> {
    this.readable = null;
    this.writable = null;
  }
  unplug(): void {
    this.out?.close();
  }

  private reply(bytes: number[]): void {
    if (!this.silent) this.out?.enqueue(withCrc(bytes));
  }

  private onFrame(f: Uint8Array): void {
    const fc = f[1]!;
    const addr = (f[2]! << 8) | f[3]!;
    if (fc === 0x03) {
      const pos = Math.round(this.positionMm * 100) >>> 0;
      const dss1 = (this.homed ? DSS1_HEND : 0) | (this.servo ? DSS1_SV : 0) | DSS1_PEND | (this.alarm ? 1 << 10 : 0);
      const regs = [pos >>> 16, pos & 0xffff, this.alarm, 0, 0, dss1, 0, 0, 0, 0];
      const data: number[] = [];
      for (const r of regs) data.push(r >>> 8, r & 0xff);
      this.reply([1, 3, 20, ...data]);
      return;
    }
    if (fc === 0x05) {
      const on = f[4] === 0xff;
      this.coils.push([addr, on]);
      if (addr === COIL_SERVO) {
        this.servo = on;
        // let go past the wall: it springs back to the wall
        if (!on && this.positionMm > this.wallMm) this.positionMm = this.wallMm;
      }
      if (addr === COIL_BRAKE_RELEASE) this.brakeReleased = on;
      if (addr === COIL_ALARM_RESET && on) this.alarm = 0;
      if (addr === COIL_MODBUS) this.modbus = on;
      if (addr === COIL_HOME && on) {
        this.positionMm = 0;
        this.homed = true;
      }
      this.reply([...f.slice(0, 6)]);
      return;
    }
    if (fc === 0x10) {
      const r = (i: number) => (f[7 + 2 * i]! << 8) | f[8 + 2 * i]!;
      const mm = ((r(0) << 16) | r(1)) / 100;
      this.moves.push({ mm, speed: ((r(4) << 16) | r(5)) / 100, accel: r(6) / 100 });
      if (!this.alarm && this.servo) this.positionMm = mm;
      this.reply([...f.slice(0, 6)]);
    }
  }
}

class FakeSerial implements SerialLike {
  picked: SerialPortLike | undefined;
  readonly ports: SerialPortLike[];
  constructor(ports: SerialPortLike[]) {
    this.ports = ports;
    this.picked = ports[0];
  }
  async requestPort(): Promise<SerialPortLike> {
    if (!this.picked) throw Object.assign(new Error("cancelled"), { name: "NotFoundError" });
    return this.picked;
  }
  async getPorts(): Promise<SerialPortLike[]> {
    return this.ports;
  }
  addEventListener(): void {}
}

class TestVideo implements PlaybackClock {
  t = 0;
  on = false;
  private ls = new Set<(e: PlaybackEvent) => void>();
  scriptMs = () => this.t;
  playing = () => this.on;
  onChange(cb: (e: PlaybackEvent) => void) {
    this.ls.add(cb);
    return () => void this.ls.delete(cb);
  }
  emit(e: PlaybackEvent) {
    for (const cb of [...this.ls]) cb(e);
  }
}

/** lets the fake clock and the promises run for `ms` */
async function run(clock: FakeClock, ms: number, step = 2): Promise<void> {
  for (let t = 0; t < ms; t += step) {
    await flush(40);
    clock.advance(step);
  }
  await flush(40);
}

function setup(opts: { machine?: FakeMachine; storage?: MemStorage } = {}) {
  const clock = new FakeClock();
  const { ctx } = fakeContext({}, clock);
  const machine = opts.machine ?? new FakeMachine();
  const serial = new FakeSerial([machine]);
  const storage = opts.storage ?? new MemStorage();
  const device = createShockspot(ctx, { serial, storage });
  return { clock, machine, serial, storage, device };
}

async function connected(t: ReturnType<typeof setup>): Promise<ShockspotDevice> {
  const p = t.device.connect();
  await run(t.clock, 1500);
  await p;
  assert.equal(t.device.status().connection, "connected", t.device.status().message);
  return t.device;
}

describe("Shockspot connection", () => {
  it("starts the machine: alarm reset, Modbus control, servo on, homing; remembers the port", async () => {
    const t = setup();
    await connected(t);
    const coils = t.machine.coils.map(([a, on]) => `${a.toString(16)}:${on ? 1 : 0}`);
    assert.deepEqual(coils, ["407:1", "407:0", "427:1", "408:0", "403:1", "40b:0", "40b:1"]);
    assert.equal(t.machine.positionMm, 0, "homed");
    assert.equal(t.machine.modbus, true);
    assert.ok(t.storage.getItem(PORT_KEY));
    assert.match(t.device.status().device!, /Shockspot · 8 in \(200 mm\)/);
  });

  it("refuses a port that doesn't answer, before anything moves", async () => {
    const machine = new FakeMachine();
    machine.silent = true;
    const t = setup({ machine });
    const p = t.device.connect();
    await run(t.clock, 2000);
    await p;
    assert.equal(t.device.status().connection, "error");
    assert.equal(t.device.status().message, MSG_NO_ANSWER);
    assert.deepEqual(machine.coils, [], "no coil was written");
    assert.equal(machine.readable, null, "port closed");
  });

  it("disconnects with a deceleration stop and the servo off", async () => {
    const t = setup();
    await connected(t);
    t.machine.coils = [];
    t.device.disconnect();
    await run(t.clock, 200);
    assert.deepEqual(t.machine.coils, [
      [COIL_DECEL_STOP, true],
      [COIL_DECEL_STOP, false],
      [COIL_BRAKE_RELEASE, false],
      [COIL_SERVO, false],
    ]);
    assert.equal(t.device.status().connection, "disconnected");
  });

  it("reports an unplugged adapter", async () => {
    const t = setup();
    await connected(t);
    t.machine.unplug();
    await run(t.clock, 50);
    assert.equal(t.device.status().connection, "error");
    assert.match(t.device.status().message!, /unplugged/);
  });

  it("resumes only the remembered port", async () => {
    const storage = new MemStorage();
    const t = setup({ storage });
    await t.device.resume();
    assert.equal(t.device.status().connection, "disconnected", "nothing remembered");
    await connected(t);
    t.device.disconnect();
    await run(t.clock, 200);
    const again = setup({ storage, machine: new FakeMachine() });
    const p = again.device.resume();
    await run(again.clock, 1500);
    await p;
    assert.equal(again.device.status().connection, "connected");
  });
});

describe("Shockspot playback", () => {
  const script = { actions: [{ at: 0, pos: 100 }, { at: 1000, pos: 0 }, { at: 2000, pos: 100 }] };

  it("maps the main script to position and moves between the entry point and the depth", async () => {
    const t = setup();
    t.device.setSettings({ originMm: 40, depthMm: 100, softness: 0, easeInS: 0 });
    await connected(t);
    const video = new TestVideo();
    const program = fakeProgram({ clock: video, script, device: t.device });
    assert.deepEqual(Object.values(program.mapping), [{ target: "position" }]);
    t.device.setProgram(program);
    video.on = true;
    video.t = 10;
    video.emit("play");
    t.machine.moves = [];
    await run(t.clock, 60);
    // heading for pos 0 at 1000 ms: script bottom = deepest = 40 + 100 mm
    assert.equal(t.machine.moves.length, 1);
    const m = t.machine.moves[0]!;
    assert.equal(m.mm, 140);
    assert.equal(m.accel, 0.5, "softness 0 = 0.5 G");
    assert.ok(m.speed > 140 && m.speed < 300, `speed ${m.speed}`);
    // pausing brakes where it is
    t.machine.coils = [];
    video.on = false;
    video.emit("pause");
    await run(t.clock, 60);
    assert.deepEqual(t.machine.coils.slice(0, 2), [
      [COIL_DECEL_STOP, true],
      [COIL_DECEL_STOP, false],
    ]);
  });

  it("takes softness from a mapped channel, else the scene, else the device", async () => {
    const t = setup();
    t.device.setSettings({ softness: 100, easeInS: 0 });
    await connected(t);
    const video = new TestVideo();
    const start = async (options?: Record<string, unknown>, soft = false) => {
      const channels = [
        { id: "stroke", actions: script.actions },
        { id: "twist", actions: [{ at: 0, pos: 0 }, { at: 3000, pos: 0 }] },
      ];
      const mapping: Record<string, { target: string }> = { stroke: { target: "position" } };
      if (soft) mapping.twist = { target: "softness" };
      t.device.setProgram(fakeProgram({ sceneId: String(Math.random()), clock: video, channels, mapping, options }));
      video.on = true;
      video.t = 10;
      video.emit("seek");
      t.machine.moves = [];
      await run(t.clock, 60);
      return t.machine.moves[0]!.accel;
    };
    assert.equal(await start(), 0.05, "the device's 100 %");
    assert.equal(await start({ softness: 0 }), 0.5, "the scene's 0 %");
    assert.equal(await start({ softness: 100 }, true), 0.5, "the channel's 0 wins");
    assert.equal(t.device.sceneSoftness(), 100);
  });

  it("stops on an alarm until Reset alarm, which homes again", async () => {
    const t = setup();
    await connected(t);
    const video = new TestVideo();
    t.device.setProgram(fakeProgram({ clock: video, script, device: t.device }));
    video.on = true;
    video.emit("play");
    t.machine.alarm = 0xa3;
    await run(t.clock, 200);
    assert.match(t.device.status().message!, /Alarm 0x00A3/);
    t.machine.moves = [];
    video.t = 1200;
    await run(t.clock, 100);
    assert.equal(t.machine.moves.length, 0, "no moves while alarmed");
    const reset = t.device.actions().find((a) => a.id === "reset");
    assert.ok(reset);
    reset.run();
    await run(t.clock, 800);
    assert.equal(t.device.status().message, undefined);
    assert.equal(t.machine.alarm, 0);
    assert.equal(t.machine.moves.length, 0, "still until the next play or seek");
    video.t = 1300;
    video.emit("seek");
    await run(t.clock, 60);
    assert.equal(t.machine.moves.length, 1, "moving again");
  });

  it("never sends a target past the end-stop margin", async () => {
    const t = setup();
    t.device.setSettings({ strokeMm: 200, originMm: 160, depthMm: 80, softness: 0, easeInS: 0 });
    await connected(t);
    const video = new TestVideo();
    t.device.setProgram(fakeProgram({ clock: video, script, device: t.device }));
    video.on = true;
    video.t = 10;
    video.emit("play");
    await run(t.clock, 60);
    assert.ok(t.machine.moves.every((m) => m.mm <= 197), JSON.stringify(t.machine.moves));
  });
});

describe("Shockspot entry point", () => {
  it("finds where the machine touches, stores it, and retracts", async () => {
    const t = setup();
    await connected(t);
    t.machine.wallMm = 42.3;
    const found = t.device.findEntryPoint();
    await run(t.clock, 8000, 5);
    assert.equal(await found, 43);
    assert.equal(t.device.settings().originMm, 43);
    assert.equal(JSON.parse(t.storage.getItem(SETTINGS_KEY)!).originMm, 43);
    assert.equal(t.machine.positionMm, 0, "back home");
    assert.equal(t.device.probe().phase, "done");
    // the brake was released only while it was let go
    assert.equal(t.machine.brakeReleased, false);
    assert.equal(t.machine.servo, true);
  });

  it("keeps the brake on while probing when asked (upright machine)", async () => {
    const t = setup();
    t.device.setSettings({ liesFlat: false });
    await connected(t);
    t.machine.wallMm = 12;
    const found = t.device.findEntryPoint();
    await run(t.clock, 6000, 5);
    assert.equal(await found, 13);
    assert.ok(!t.machine.coils.some(([a, on]) => a === COIL_BRAKE_RELEASE && on));
  });

  it("reports nothing found and can be stopped", async () => {
    const t = setup();
    t.device.setSettings({ strokeMm: 200 });
    await connected(t);
    const none = t.device.findEntryPoint();
    await run(t.clock, 30000, 10);
    await assert.rejects(none, /Nothing found up to 197 mm/);
    assert.equal(t.device.probe().phase, "failed");
    assert.equal(t.machine.positionMm, 0);

    const stopped = t.device.findEntryPoint();
    await run(t.clock, 600, 5);
    t.device.stopNow();
    await run(t.clock, 800, 5);
    await assert.rejects(stopped, /Stopped/);
  });
});

describe("Shockspot pause and easing in", () => {
  const script = { actions: Array.from({ length: 40 }, (_, i) => ({ at: i * 400, pos: i % 2 ? 100 : 0 })) };

  async function playing(settings: Parameters<ShockspotDevice["setSettings"]>[0]) {
    const t = setup();
    t.device.setSettings(settings);
    await connected(t);
    const video = new TestVideo();
    t.device.setProgram(fakeProgram({ clock: video, script, device: t.device }));
    const advance = async (ms: number) => {
      for (let i = 0; i < ms / 10; i++) {
        if (video.on) video.t += 10;
        await run(t.clock, 10, 5);
      }
    };
    const play = async () => {
      video.on = true;
      video.emit("play");
    };
    const pause = async () => {
      video.on = false;
      video.emit("pause");
    };
    return { ...t, video, advance, play, pause };
  }

  it("lets go on pause when it lies flat, and takes hold again on play before moving", async () => {
    const t = await playing({ easeInS: 0, softness: 0 });
    await t.play();
    await t.advance(300);
    t.machine.coils = [];
    await t.pause();
    await t.advance(200);
    assert.deepEqual(t.machine.coils.slice(-2), [
      [COIL_SERVO, false],
      [COIL_BRAKE_RELEASE, true],
    ]);
    assert.equal(t.device.position().grip, "free");
    // pushed while loose: the position follows the machine
    t.machine.positionMm = 30;
    await t.advance(200);
    assert.equal(t.device.position().mm, 30);
    t.machine.coils = [];
    t.machine.moves = [];
    await t.play();
    await t.advance(400);
    assert.deepEqual(t.machine.coils.slice(0, 2), [
      [COIL_BRAKE_RELEASE, false],
      [COIL_SERVO, true],
    ]);
    assert.equal(t.device.position().grip, "held");
    assert.ok(t.machine.moves.length > 0, "moving again");
  });

  it("only brakes on pause when it stands upright", async () => {
    const t = await playing({ easeInS: 0, liesFlat: false });
    await t.play();
    await t.advance(300);
    t.machine.coils = [];
    await t.pause();
    await t.advance(300);
    assert.ok(!t.machine.coils.some(([a]) => a === COIL_SERVO || a === COIL_BRAKE_RELEASE), JSON.stringify(t.machine.coils));
    assert.equal(t.device.position().grip, "held");
  });

  it("reports when the machine doesn't take hold again, and Reset alarm recovers", async () => {
    const t = await playing({ easeInS: 0 });
    await t.play();
    await t.advance(200);
    await t.pause();
    await t.advance(200);
    // the servo won't come on
    const orig = t.machine.servo;
    Object.defineProperty(t.machine, "servo", { get: () => false, set: () => undefined, configurable: true });
    await t.play();
    await t.advance(300);
    assert.equal(t.device.status().message, MSG_NO_HOLD);
    assert.ok(t.device.actions().some((a) => a.id === "reset"));
    delete (t.machine as { servo?: boolean }).servo;
    t.machine.servo = orig;
  });

  it("eases in: the first moves after play are soft and slow, then full", async () => {
    const t = await playing({ easeInS: 2, softness: 0, originMm: 0, depthMm: 150, maxSpeed: 500 });
    await t.play();
    await t.advance(3000);
    const early = t.machine.moves.slice(0, 2);
    const late = t.machine.moves.slice(-2);
    assert.ok(early[0]!.accel <= 0.06, `starts soft: ${JSON.stringify(early)}`);
    assert.ok(early[0]!.speed <= 50.5, "starts slow");
    assert.equal(late[late.length - 1]!.accel, 0.5, "full softness 0 after easing in");
    const span = (ms: typeof early) => Math.abs(ms[0]!.mm - ms[1]!.mm);
    assert.ok(span(early) < span(late), `strokes grow: ${span(early)} -> ${span(late)}`);
  });
});

describe("Shockspot simulation", () => {
  it("follows the script without a machine while the preview asks for it", async () => {
    const clock = new FakeClock();
    const { ctx } = fakeContext({}, clock);
    const device = createShockspot(ctx, { serial: null, storage: new MemStorage() });
    device.setSettings({ originMm: 20, depthMm: 100, easeInS: 0, softness: 0 });
    const video = new TestVideo();
    device.setProgram(fakeProgram({ clock: video, script: { actions: [{ at: 0, pos: 100 }, { at: 1000, pos: 0 }] }, device }));
    video.on = true;
    video.emit("play");
    await run(clock, 100);
    assert.equal(device.position().mm, 0, "nothing without simulate()");
    device.simulate(true);
    for (let i = 0; i < 100; i++) {
      video.t += 10;
      await run(clock, 10, 5);
    }
    const p = device.position();
    assert.equal(p.virtual, true);
    assert.ok(Math.abs(p.mm - 120) < 1, `at the deep end on time: ${p.mm}`);
    video.on = false;
    video.emit("pause");
    assert.equal(device.position().grip, "free");
    device.simulate(false);
    assert.equal(device.position().virtual, false);
  });
});
