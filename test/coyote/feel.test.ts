// The Coyote's pulse feel: fixed frequency and shape per channel (device,
// scene), and per-channel script values winning over them.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_FEEL,
  feelKey,
  loadFeel,
  readFeelPatch,
  resolveFeel,
  saveFeel,
  sceneFeel,
  withSceneFeel,
} from "../../src/coyote/feel.ts";
import { computePlan, pulseFor, SILENT_CHANNEL, type ChannelPlan, type PlanInput } from "../../src/coyote/plan.ts";
import { v2Wave } from "../../src/coyote/v2.ts";
import { v3Wave } from "../../src/coyote/v3.ts";
import { createCoyoteV3 } from "../../src/coyote/v3.ts";
import { Z_SOFT, SILENT_WAVE } from "../../src/coyote/protocol-v2.ts";
import { SILENT_V3_WAVE } from "../../src/coyote/protocol-v3.ts";
import { createDeviceManager, type SceneProgramSource } from "../../src/devices/manager.ts";
import { createDriverRegistry, type DriverBaseContext } from "../../src/devices/registry.ts";
import type { DriveFrame, PlaybackClock } from "../../src/devices/types.ts";
import { DEFAULT_SETTINGS } from "../../src/sync/settings.ts";
import { MemStorage } from "../fakes/bluetooth.ts";
import { FakeClock } from "../fakes/clock.ts";
import { fakeContext } from "../fakes/context.ts";
import { FakeDevice } from "../fakes/device.ts";
import { CAL } from "./fakes.ts";

const RANGE = { minHz: 10, maxHz: 100 };
const base = (over: Partial<PlanInput> = {}): PlanInput => ({ now: 1000, calibration: CAL, speed: RANGE, ...over });
const drive = (frame: DriveFrame, over: Partial<PlanInput> = {}) => computePlan(base({ frame: { frame, at: 1000 }, ...over }));

describe("feel layers", () => {
  it("defaults to 50 Hz and a full shape (what the Coyote output before)", () => {
    assert.deepEqual(resolveFeel(), { a: { hz: 50, shape: 100 }, b: { hz: 50, shape: 100 } });
    assert.deepEqual(DEFAULT_FEEL, resolveFeel({}));
  });

  it("takes each field from the first layer that sets it", () => {
    const scene = { a: { hz: 20 } };
    const device = { a: { hz: 80, shape: 40 }, b: { shape: 70 } };
    assert.deepEqual(resolveFeel(scene, device), { a: { hz: 20, shape: 40 }, b: { hz: 50, shape: 70 } });
  });

  it("reads scene options freqA / shapeA / freqB / shapeB, clamped and rounded", () => {
    assert.deepEqual(sceneFeel({ freqA: 30.4, shapeB: "60", freqB: 999, shapeA: -5, generate: "x" }), {
      a: { hz: 30, shape: 0 },
      b: { hz: 200, shape: 60 },
    });
    assert.deepEqual(sceneFeel({ freqA: "fast" }), {});
    assert.deepEqual(sceneFeel(undefined), {});
  });

  it("sets and removes one scene field, keeping other options", () => {
    const o = withSceneFeel({ generate: "gentle" }, "a", "hz", 35);
    assert.deepEqual(o, { generate: "gentle", freqA: 35 });
    assert.deepEqual(withSceneFeel(o, "b", "shape", 150), { generate: "gentle", freqA: 35, shapeB: 100 });
    assert.deepEqual(withSceneFeel(o, "a", "hz", undefined), { generate: "gentle" });
    assert.equal(withSceneFeel({ freqA: 35 }, "a", "hz", undefined), undefined, "nothing left");
  });

  it("stores the device feel per physical device; an empty one is removed", () => {
    const storage = new MemStorage();
    assert.deepEqual(loadFeel("coyote-v3", "c3", storage), {});
    assert.equal(saveFeel("coyote-v3", "c3", { a: { hz: 40 }, b: { shape: 300 } }, storage), true);
    assert.equal(feelKey("coyote-v3", "c3"), "toysync.feel.coyote-v3.c3");
    assert.deepEqual(loadFeel("coyote-v3", "c3", storage), { a: { hz: 40 }, b: { shape: 100 } });
    saveFeel("coyote-v3", "c3", {}, storage);
    assert.equal(storage.getItem("toysync.feel.coyote-v3.c3"), null);
    storage.setItem("toysync.feel.coyote-v3.c3", "{broken");
    assert.deepEqual(loadFeel("coyote-v3", "c3", storage), {});
    assert.deepEqual(readFeelPatch({ a: { hz: "x" }, c: { hz: 3 } }), {});
  });
});

describe("pulse frequency and shape per channel", () => {
  it("uses the fixed feel where no script channel drives them", () => {
    const feel = resolveFeel({ a: { hz: 20, shape: 50 }, b: { hz: 80 } });
    const p = drive({ intensity: 1, balance: 0.5 }, { feel });
    assert.equal(p.a.periodMs, 50);
    assert.equal(p.a.shape, 0.5);
    assert.equal(p.b.periodMs, Math.round(1000 / 80));
    assert.equal(p.b.shape, 1);
  });

  it("a per-channel script value wins over the both-channels one, which wins over the feel", () => {
    const feel = resolveFeel({ a: { hz: 20, shape: 50 }, b: { hz: 20, shape: 50 } });
    const f: DriveFrame = { intensity: 1, balance: 0.5, speed: 0, speedB: 1, shapeA: 0.25 };
    assert.deepEqual(pulseFor(f, "a", RANGE, feel), { hz: 10, shape: 0.25 });
    assert.deepEqual(pulseFor(f, "b", RANGE, feel), { hz: 100, shape: 0.5 });
    assert.deepEqual(pulseFor({ intensity: 1, balance: 0.5, shape: 0.8 }, "b", RANGE, feel), { hz: 20, shape: 0.8 });
  });

  it("strength stays with the script and the calibration", () => {
    const quiet = drive({ intensity: 1, balance: 0.5 }, { feel: resolveFeel({ a: { shape: 10 } }) });
    const full = drive({ intensity: 1, balance: 0.5 });
    assert.equal(quiet.a.level, full.a.level);
  });

  it("plays the test pulse in the fixed feel", () => {
    const p = computePlan(base({ test: { start: 900 }, feel: resolveFeel({ a: { hz: 25, shape: 60 } }) }));
    assert.equal(p.source, "test");
    assert.equal(p.a.periodMs, 40);
    assert.equal(p.a.shape, 0.6);
  });

  it("keeps nudges sharp and full whatever the feel", () => {
    const p = computePlan(base({ nudge: { start: 990 }, feel: resolveFeel({ a: { hz: 5, shape: 10 } }) }));
    assert.equal(p.source, "nudge");
    assert.equal(p.a.sharp, true);
    assert.equal(p.a.shape, 1);
  });
});

describe("pulse shape on the wire", () => {
  const ch = (shape: number): ChannelPlan => ({ level: 60, periodMs: 20, sharp: false, slots: [100, 100, 100, 100], shape });

  it("Coyote 3.0: scales the waveform intensity", () => {
    assert.deepEqual(v3Wave(ch(1), 60, 60).intensity, [100, 100, 100, 100]);
    assert.deepEqual(v3Wave(ch(0.4), 60, 60).intensity, [40, 40, 40, 40]);
    assert.deepEqual(v3Wave(SILENT_CHANNEL, 0, 60), SILENT_V3_WAVE);
  });

  it("Coyote 2.0: narrows the pulse width, 100 % = the old 60 µs; 0 is silence", () => {
    assert.equal(v2Wave(ch(1), 60).z, Z_SOFT);
    assert.equal(v2Wave(ch(0.5), 60).z, Math.round(Z_SOFT / 2));
    assert.deepEqual(v2Wave(ch(0), 60), SILENT_WAVE);
  });
});

describe("the Coyote device's feel", () => {
  it("is the scene's, else the device's own (stored per device), else the default; tells listeners", () => {
    const f = fakeContext();
    const storage = new MemStorage();
    const d = createCoyoteV3(f.ctx, { storage, worker: null, pageEvents: null });
    let changes = 0;
    d.onFeel(() => changes++);
    assert.deepEqual(d.feel(), DEFAULT_FEEL);
    d.setDeviceFeel({ a: { hz: 30, shape: 70 } });
    assert.deepEqual(d.deviceFeel(), { a: { hz: 30, shape: 70 } });
    assert.ok(storage.getItem(feelKey("coyote-v3", d.id)));
    d.setSceneOptions({ freqA: 12 });
    assert.deepEqual(d.feel().a, { hz: 12, shape: 70 });
    d.setSceneOptions({ freqA: 12 });
    assert.equal(changes, 2, "an unchanged scene feel isn't announced");
    d.setSceneOptions(undefined);
    assert.deepEqual(d.feel().a, { hz: 30, shape: 70 });
    assert.equal(changes, 3);
    d.dispose();
  });
});

class OptionsDevice extends FakeDevice {
  options: (Readonly<Record<string, unknown>> | undefined)[] = [];
  setSceneOptions(o: Readonly<Record<string, unknown>> | undefined) {
    this.options.push(o);
  }
}

describe("scene options for DriveFrame devices", () => {
  it("the manager hands them over when a scene opens, changes and closes", () => {
    const t = new FakeClock();
    const registry = createDriverRegistry();
    const context: DriverBaseContext = { settings: () => DEFAULT_SETTINGS, onSettings: () => () => undefined, timers: t, now: t.now };
    registry.register("coyote-v3", () => new OptionsDevice("coyote-v3"));
    const manager = createDeviceManager({ context, registry, timers: t });
    const d = manager.device("coyote-v3") as OptionsDevice;
    const clock: PlaybackClock = { scriptMs: () => 0, playing: () => false, onChange: () => () => undefined };
    let options: Record<string, unknown> | undefined = { freqA: 30 };
    const src: SceneProgramSource = {
      sceneId: "7",
      clock,
      channels: [{ id: "stroke", actions: [{ at: 0, pos: 0 }] }],
      mapping: () => ({ stroke: { target: "auto" } }),
      options: () => options,
      gain: () => 1,
    };
    manager.setScene(src);
    options = { freqA: 40 };
    manager.setScene({ ...src });
    manager.setScene(null);
    assert.deepEqual(d.options, [{ freqA: 30 }, { freqA: 40 }, undefined]);
  });
});
