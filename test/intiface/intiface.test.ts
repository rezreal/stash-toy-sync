import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createButtplugClient, msgUnreachable, type SocketLike } from "../../src/intiface/client.ts";
import { createIntifaceStroker, createIntifaceVibe } from "../../src/intiface/device.ts";
import { linearCmd, parseDevice, parseFrame, quantize, vibrateCmd } from "../../src/intiface/protocol.ts";
import { POSITION_TARGET } from "../../src/blestroker/device.ts";
import { createClaimRegistry } from "../../src/devices/claims.ts";
import type { DeviceProgram, PlaybackClock, PlaybackEvent } from "../../src/devices/types.ts";
import { parseSettings } from "../../src/sync/settings.ts";
import { FakeClock, flush } from "../fakes/clock.ts";
import { fakeContext } from "../fakes/context.ts";
import { MemStorage } from "../fakes/bluetooth.ts";

const VIBE = {
  DeviceIndex: 0,
  DeviceName: "Satisfyer Pro 2",
  DeviceMessages: {
    ScalarCmd: [
      { StepCount: 20, ActuatorType: "Vibrate" },
      { StepCount: 10, ActuatorType: "Constrict" },
    ],
    SensorReadCmd: [{ SensorType: "Battery", SensorRange: [[0, 100]] }],
  },
};
const VIBE2 = { DeviceIndex: 2, DeviceName: "Lelo Sona", DeviceMessages: { ScalarCmd: [{ StepCount: 100, ActuatorType: "Vibrate" }] } };
const STROKER = { DeviceIndex: 1, DeviceName: "OSSM", DeviceDisplayName: "My OSSM", DeviceMessages: { LinearCmd: [{ StepCount: 100 }] } };

/** a Buttplug server behind a fake WebSocket: answers the handshake and every request with Ok */
class FakeServer {
  sockets: FakeSocket[] = [];
  devices: unknown[] = [VIBE, STROKER];
  received: [string, Record<string, unknown>][] = [];
  refuse = false;
  maxPing = 0;
  factory = (url: string): SocketLike => {
    const s = new FakeSocket(this, url);
    this.sockets.push(s);
    queueMicrotask(() => (this.refuse ? s.drop() : s.open()));
    return s;
  };
  get last() {
    return this.sockets.at(-1)!;
  }
  of(type: string) {
    return this.received.filter(([t]) => t === type).map(([, b]) => b);
  }
}
class FakeSocket implements SocketLike {
  readyState = 0;
  onopen: ((e: unknown) => void) | null = null;
  onclose: ((e: unknown) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  server: FakeServer;
  url: string;
  constructor(server: FakeServer, url: string) {
    this.server = server;
    this.url = url;
  }
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  drop() {
    this.readyState = 3;
    this.onclose?.({});
  }
  close() {
    this.readyState = 3;
  }
  push(m: Record<string, unknown>) {
    queueMicrotask(() => this.onmessage?.({ data: JSON.stringify([m]) }));
  }
  send(data: string) {
    for (const [type, body] of parseFrame(data)) {
      this.server.received.push([type, body]);
      const Id = body.Id;
      if (type === "RequestServerInfo") this.push({ ServerInfo: { Id, ServerName: "Intiface Central", MessageVersion: 3, MaxPingTime: this.server.maxPing } });
      else if (type === "RequestDeviceList") this.push({ DeviceList: { Id, Devices: this.server.devices } });
      else if (type === "SensorReadCmd") this.push({ SensorReading: { Id, DeviceIndex: body.DeviceIndex, SensorIndex: 0, SensorType: "Battery", Data: [73] } });
      else this.push({ Ok: { Id } });
    }
  }
}

function setup(settings = {}, opts: { claims?: ReturnType<typeof createClaimRegistry>; id?: string; ordinal?: number; clock?: FakeClock } = {}) {
  const f = fakeContext(settings, opts.clock, {
    instance: { id: opts.id ?? "i1", name: "Intiface", ordinal: opts.ordinal ?? 1 },
    ...(opts.claims ? { claims: opts.claims } : {}),
  });
  return f;
}

describe("Buttplug messages", () => {
  it("parses devices and builds ScalarCmd / LinearCmd", () => {
    const d = parseDevice(VIBE)!;
    assert.equal(d.batterySensor, 0);
    assert.deepEqual(vibrateCmd(5, d, 0.52), {
      ScalarCmd: { Id: 5, DeviceIndex: 0, Scalars: [{ Index: 0, Scalar: 0.5, ActuatorType: "Vibrate" }] },
    });
    // a tiny level stays on
    assert.equal(quantize(0.001, 20), 0.05);
    assert.equal(quantize(0, 20), 0);
    assert.equal(linearCmd(1, d, 0.5, 300), undefined);
    const s = parseDevice(STROKER)!;
    assert.equal(s.displayName, "My OSSM");
    assert.equal(vibrateCmd(1, s, 1), undefined);
    assert.deepEqual(linearCmd(2, s, 1.5, 299.6), { LinearCmd: { Id: 2, DeviceIndex: 1, Vectors: [{ Index: 0, Duration: 300, Position: 1 }] } });
    assert.equal(parseDevice({ DeviceName: "x" }), undefined);
    assert.deepEqual(parseFrame("not json"), []);
  });

  it("reads the server address setting", () => {
    assert.equal(parseSettings({}).intifaceUrl, "ws://127.0.0.1:12345");
    assert.equal(parseSettings({ intifaceUrl: "192.168.1.5:12345" }).intifaceUrl, "ws://192.168.1.5:12345");
    assert.equal(parseSettings({ intifaceUrl: "wss://pc.local:12345" }).intifaceUrl, "wss://pc.local:12345");
    assert.equal(parseSettings({ intifaceUrl: "http://x y" }).intifaceUrl, "ws://127.0.0.1:12345");
    assert.match(msgUnreachable("ws://192.168.1.5:12345"), /wss:\/\//);
    assert.doesNotMatch(msgUnreachable("ws://127.0.0.1:12345"), /wss:\/\//);
  });
});

describe("Buttplug client", () => {
  it("handshakes, lists devices, scans, and stops all on the last release", async () => {
    const server = new FakeServer();
    const clock = new FakeClock();
    const c = createButtplugClient("ws://127.0.0.1:12345", { socket: server.factory, timers: clock });
    c.acquire();
    await flush();
    assert.equal(c.status().connection, "connected");
    assert.equal(c.status().server, "Intiface Central");
    assert.deepEqual(c.devices().map((d) => d.name), ["Satisfyer Pro 2", "OSSM"]);
    assert.equal(server.of("RequestServerInfo")[0]!.MessageVersion, 3);
    assert.equal(server.of("StartScanning").length, 1);
    server.last.push({ DeviceAdded: { Id: 0, ...VIBE2 } });
    await flush();
    assert.equal(c.devices().length, 3);
    server.last.push({ DeviceRemoved: { Id: 0, DeviceIndex: 0 } });
    await flush();
    assert.deepEqual(c.devices().map((d) => d.index), [1, 2]);
    c.release();
    assert.equal(server.of("StopAllDevices").length, 1);
    assert.equal(c.status().connection, "disconnected");
  });

  it("pings within MaxPingTime and reconnects after a drop", async () => {
    const server = new FakeServer();
    server.maxPing = 1000;
    const clock = new FakeClock();
    const c = createButtplugClient("ws://h:1", { socket: server.factory, timers: clock, reconnectDelaysMs: [500] });
    c.acquire();
    await flush();
    clock.advance(600);
    await flush();
    assert.equal(server.of("Ping").length, 1);
    server.last.drop();
    assert.equal(c.status().connection, "connecting");
    assert.deepEqual(c.devices(), []);
    clock.advance(500);
    await flush();
    assert.equal(server.sockets.length, 2);
    assert.equal(c.status().connection, "connected");
    c.release();
  });

  it("explains an unreachable server and keeps retrying", async () => {
    const server = new FakeServer();
    server.refuse = true;
    const clock = new FakeClock();
    const c = createButtplugClient("ws://127.0.0.1:12345", { socket: server.factory, timers: clock, reconnectDelaysMs: [1000] });
    c.acquire();
    await flush();
    assert.equal(c.status().connection, "connecting");
    assert.match(c.status().message!, /Start Intiface Central/);
    server.refuse = false;
    clock.advance(1000);
    await flush();
    assert.equal(c.status().connection, "connected");
    c.release();
  });

  it("rejects a request on the server's Error", async () => {
    const server = new FakeServer();
    const clock = new FakeClock();
    const c = createButtplugClient("ws://h:1", { socket: server.factory, timers: clock });
    c.acquire();
    await flush();
    const p = c.request("VibrateCmd");
    const id = server.received.at(-1)![1].Id;
    server.last.onmessage!({ data: JSON.stringify([{ Error: { Id: id, ErrorMessage: "nope", ErrorCode: 3 } }]) });
    await assert.rejects(p, /nope/);
    c.release();
  });
});

/** a playback clock on the fake clock */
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
}

describe("Intiface devices", () => {
  it("a vibrator binds the first toy that vibrates and sends levels as ScalarCmd", async () => {
    const server = new FakeServer();
    const f = setup();
    const client = createButtplugClient("ws://127.0.0.1:12345", { socket: server.factory, timers: f.clock });
    const storage = new MemStorage();
    const v = createIntifaceVibe(f.ctx, { client: () => client, storage });
    await v.connect();
    await flush();
    const s = v.status();
    assert.equal(s.connection, "connected");
    assert.equal(s.device, "Satisfyer Pro 2");
    assert.equal(s.battery, 73);
    v.drive({ intensity: 0.5, balance: 0.5, speed: 0.5 });
    f.clock.advance(200);
    await flush();
    const cmds = server.of("ScalarCmd");
    assert.ok(cmds.length >= 1);
    const last = cmds.at(-1)!.Scalars as { Index: number; Scalar: number; ActuatorType: string }[];
    // only the Vibrate actuator; Constrict is left alone
    assert.deepEqual(last, [{ Index: 0, Scalar: 0.5, ActuatorType: "Vibrate" }]);
    assert.equal(v.id, "intiface:Satisfyer Pro 2");
    v.disconnect();
    await flush();
    assert.ok(server.of("StopDeviceCmd").length >= 1);
    assert.equal(v.status().connection, "disconnected");
    v.dispose!();
  });

  it("two vibrator instances bind different toys, and the remembered one comes back", async () => {
    const server = new FakeServer();
    server.devices = [VIBE, VIBE2];
    const clock = new FakeClock();
    const claims = createClaimRegistry();
    const client = createButtplugClient("ws://127.0.0.1:12345", { socket: server.factory, timers: clock });
    const storage = new MemStorage();
    const a = createIntifaceVibe(setup({}, { claims, clock, id: "a" }).ctx, { client: () => client, storage });
    const b = createIntifaceVibe(setup({}, { claims, clock, id: "b", ordinal: 2 }).ctx, { client: () => client, storage });
    await a.connect();
    await b.connect();
    await flush();
    assert.equal(a.status().device, "Satisfyer Pro 2");
    assert.equal(b.status().device, "Lelo Sona");
    assert.equal(server.sockets.length, 1);
    a.dispose!();
    b.dispose!();
    // b resumes to its own toy, even when it is listed first
    server.devices = [VIBE2, VIBE];
    const b2 = createIntifaceVibe(setup({}, { claims, clock, id: "b", ordinal: 2 }).ctx, { client: () => client, storage });
    await b2.resume!();
    await flush();
    assert.equal(b2.status().device, "Lelo Sona");
    b2.dispose!();
  });

  it("waits for a toy that can do the job", async () => {
    const server = new FakeServer();
    server.devices = [VIBE];
    const f = setup();
    const client = createButtplugClient("ws://127.0.0.1:12345", { socket: server.factory, timers: f.clock });
    const st = createIntifaceStroker(f.ctx, { client: () => client, storage: new MemStorage() });
    await st.connect();
    await flush();
    assert.equal(st.status().connection, "connecting");
    assert.match(st.status().message!, /stroke/);
    server.last.push({ DeviceAdded: { Id: 0, ...STROKER } });
    await flush();
    assert.equal(st.status().connection, "connected");
    assert.equal(st.status().device, "My OSSM");
    st.dispose!();
  });

  it("a stroker plays the script as LinearCmd moves", async () => {
    const server = new FakeServer();
    const f = setup();
    const client = createButtplugClient("ws://127.0.0.1:12345", { socket: server.factory, timers: f.clock });
    const st = createIntifaceStroker(f.ctx, { client: () => client, storage: new MemStorage() });
    await st.connect();
    await flush();
    const clock = new TestClock(f.clock);
    const program: DeviceProgram = {
      sceneId: "1",
      clock,
      channels: [
        {
          id: "stroke",
          actions: [
            { at: 0, pos: 0 },
            { at: 400, pos: 100 },
            { at: 800, pos: 0 },
          ],
        },
      ],
      mapping: { stroke: { target: POSITION_TARGET } },
      gain: () => 1,
    };
    st.setProgram(program);
    clock.play();
    for (let i = 0; i < 90; i++) {
      f.clock.advance(10);
      await flush(5);
    }
    const moves = server.of("LinearCmd").map((b) => (b.Vectors as { Position: number; Duration: number }[])[0]!);
    assert.deepEqual(
      moves.map((m) => m.Position),
      [1, 0],
    );
    assert.ok(moves[0]!.Duration > 350 && moves[0]!.Duration <= 400);
    st.dispose!();
  });

  it("moves to another server when the address setting changes", async () => {
    const server = new FakeServer();
    const f = setup();
    const clients = new Map<string, ReturnType<typeof createButtplugClient>>();
    const clientFor = (url: string) => {
      if (!clients.has(url)) clients.set(url, createButtplugClient(url, { socket: server.factory, timers: f.clock }));
      return clients.get(url)!;
    };
    const v = createIntifaceVibe(f.ctx, { client: clientFor, storage: new MemStorage() });
    await v.connect();
    await flush();
    f.update({ intifaceUrl: "ws://10.0.0.2:12345" });
    await flush();
    assert.equal(server.last.url, "ws://10.0.0.2:12345");
    assert.equal(clients.get("ws://127.0.0.1:12345")!.status().connection, "disconnected");
    assert.equal(v.status().connection, "connected");
    v.dispose!();
  });
});
