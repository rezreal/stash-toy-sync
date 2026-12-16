// Edging in the plugin: the hold reaches self-timed devices through the
// manager, plugins steer and follow it through the hook, the settings parse,
// and low batteries are pointed out.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createDeviceManager } from "../../src/devices/manager.ts";
import { createDriverRegistry } from "../../src/devices/registry.ts";
import { createEdgingController, type EdgeEvent, type OrgasmEvent } from "../../src/edging/controller.ts";
import { knockOnEdge } from "../../src/edging/knock.ts";
import { EDGE_EVENT, EDGING_EVENT, installHook, ORGASM_EVENT, stableToySyncKey, STATUS_EVENT, type HookWindow, type ToySyncStatus } from "../../src/hook.ts";
import { settingsRows } from "../../src/pages/devicesView.ts";
import { batteryLow, batteryWarnings, LOW_BATTERY_PERCENT, pressureWarnings } from "../../src/player/view.ts";
import { createSyncEngine } from "../../src/sync/engine.ts";
import { createGainCombiner } from "../../src/sync/gain.ts";
import { createNudgeLimiter } from "../../src/sync/nudge.ts";
import { DEFAULT_SETTINGS, parseSettings } from "../../src/sync/settings.ts";
import { FakeClock } from "../fakes/clock.ts";
import { fakeContext } from "../fakes/context.ts";
import { FakeDevice, FakeSelfTimedDevice } from "../fakes/device.ts";
import { FakeVideo } from "../fakes/playback.ts";

let nudgeShare = 1;
function rig(active = false) {
  const clock = new FakeClock();
  const registry = createDriverRegistry();
  const stroker = new FakeSelfTimedDevice("tcode");
  const toy = new FakeDevice("coyote-v3", "c-1");
  registry.register("tcode", () => stroker);
  registry.register("coyote-v3", () => toy);
  const { ctx } = fakeContext({}, clock);
  const manager = createDeviceManager({ context: ctx, registry, timers: clock, storage: null });
  const gains = createGainCombiner();
  const engine = createSyncEngine({ output: { drive: (f) => manager.driveAll(f) }, gain: () => gains.gain(), now: clock.now, timers: clock });
  const edging = createEdgingController({
    now: clock.now,
    timers: clock,
    random: () => 0,
    // a 4 s window: one fresh contraction is 15 per minute, two quick ones pass 20
    settings: () => ({ active, threshold: 20, windowMs: 4000, cooldownMs: 3000, rampMs: 10_000, nudgeShare, slowest: 1 }),
    playing: () => true,
    setGain: (g) => gains.set("toysync.edging", g),
    setHeld: (h) => manager.setHeld(h),
  });
  const win = new EventTarget() as HookWindow;
  const edges: EdgeEvent[] = [];
  win.addEventListener(EDGE_EVENT, (e) => edges.push((e as CustomEvent<EdgeEvent>).detail));
  const orgasms: OrgasmEvent[] = [];
  win.addEventListener(ORGASM_EVENT, (e) => orgasms.push((e as CustomEvent<OrgasmEvent>).detail));
  const statuses: ToySyncStatus[] = [];
  win.addEventListener(STATUS_EVENT, (e) => statuses.push((e as CustomEvent<ToySyncStatus>).detail));
  const uninstall = installHook(win, { manager, engine, gains, edging, nudges: createNudgeLimiter(clock.now), sceneOpen: () => true, timers: clock, now: clock.now });
  const feed = (values: number[]) => {
    for (const v of values) {
      edging.reading(v, clock.t);
      clock.advance(100);
    }
  };
  const allow = (detail: unknown) => win.dispatchEvent(new CustomEvent(EDGING_EVENT, { detail }));
  return { clock, manager, stroker, toy, gains, edging, win, edges, orgasms, statuses, uninstall, feed, allow };
}

const CALM = new Array<number>(5).fill(1);
/** two quick contractions: the edge */
const SQUEEZE = [1, 4, 7, 4, 1, 1, 4, 7, 4, 1];

describe("the manager's hold", () => {
  it("takes the program from self-timed devices and gives it back", () => {
    const r = rig();
    const video = new FakeVideo();
    const channels = [{ id: "stroke", actions: [{ at: 0, pos: 0 }, { at: 1000, pos: 100 }] }];
    r.manager.setScene({ sceneId: "7", clock: video, channels, mapping: () => ({ stroke: { target: "L0" } }), options: () => undefined, gain: () => 1 });
    const n = r.stroker.programs.length;
    assert.ok(r.stroker.programs.at(-1), "playing the scene");
    r.manager.setHeld(true);
    assert.equal(r.manager.held(), true);
    assert.equal(r.stroker.programs.at(-1), null, "held: no program");
    assert.equal(r.stroker.programs.length, n + 1);
    assert.ok(r.manager.program("tcode"), "program() still says what it would play");
    r.manager.setHeld(true);
    assert.equal(r.stroker.programs.length, n + 1, "nothing is sent twice");
    r.manager.setHeld(false);
    assert.equal(r.stroker.programs.at(-1)?.sceneId, "7");
    // a scene that opens during a hold waits for its end
    r.manager.setHeld(true);
    r.manager.setScene({ sceneId: "8", clock: video, channels, mapping: () => ({ stroke: { target: "L0" } }), options: () => undefined, gain: () => 1 });
    assert.equal(r.stroker.programs.at(-1), null);
    r.manager.setHeld(false);
    assert.equal(r.stroker.programs.at(-1)?.sceneId, "8");
  });
});

describe("edging through the hook", () => {
  it("a plugin denies release: the edge stops the gain and holds the stroker, and is reported", () => {
    const r = rig(true);
    assert.equal(r.gains.gain(), 1);
    r.allow({ source: "skilltree", allow: false });
    r.feed(CALM);
    assert.equal(r.win.stashToySync!.status().edging!.armed, true);
    r.feed(SQUEEZE);
    assert.equal(r.gains.gain(), 0);
    assert.equal(r.manager.held(), true);
    assert.equal(r.edges.length, 1);
    assert.deepEqual(Object.keys(r.edges[0]!).sort(), ["at", "density", "edges", "threshold"]);
    const last = r.statuses.at(-1)!;
    assert.equal(last.edging!.phase, "cooldown");
    assert.equal(last.gain, 0);
    // release is allowed again: everything is back at once
    r.allow({ source: "skilltree", allow: true });
    assert.equal(r.gains.gain(), 1);
    assert.equal(r.manager.held(), false);
    assert.equal(r.statuses.at(-1)!.edging!.armed, false);
  });

  it("multiplies with the gain of other plugins", () => {
    const r = rig(true);
    r.gains.set("skilltree", 0.5);
    r.feed(CALM);
    assert.equal(r.gains.gain(), 0.5);
    r.feed([1, 2, 3, 2, 1]); // one contraction: 15 per minute, three quarters of the edge
    assert.ok(r.gains.gain() < 0.4 && r.gains.gain() > 0, `gain ${r.gains.gain()}`);
  });

  it("ignores malformed requests and stops listening when uninstalled", () => {
    const r = rig();
    const info = console.info;
    console.info = () => undefined;
    try {
      r.allow({ allow: false });
      r.allow({ source: "x", allow: "nope" });
      r.allow(undefined);
    } finally {
      console.info = info;
    }
    assert.equal(r.edging.status().armed, false);
    r.uninstall();
    r.allow({ source: "skilltree", allow: false });
    assert.equal(r.edging.status().armed, false);
  });

  it("reports an orgasm that happened while release was denied", () => {
    const r = rig(true);
    r.feed(new Array<number>(30).fill(1));
    for (let i = 0; i < 8; i++) r.feed([3.5, 4.5, 6, 4.5, 3.5, 3.5, 3.5, 3.5]);
    assert.equal(r.orgasms.length, 1);
    assert.equal(r.orgasms[0]!.allowed, false);
    assert.equal(r.orgasms[0]!.rhythmic, true);
  });

  it("a moving density alone isn't a status change of its own", () => {
    const a: ToySyncStatus = { devices: [], frame: null, gain: 1, edging: { armed: true, phase: "running", density: 5, threshold: 20, gain: 1, edges: 0, peak: 5, contractions: 2, rate: 1 } };
    const b: ToySyncStatus = { ...a, edging: { ...a.edging!, density: 7.5, peak: 7.5, contractions: 3 } };
    const c: ToySyncStatus = { ...a, edging: { ...a.edging!, phase: "cooldown" } };
    assert.equal(stableToySyncKey(a), stableToySyncKey(b));
    assert.notEqual(stableToySyncKey(a), stableToySyncKey(c));
  });
});

describe("a knock at the edge", () => {
  function knocking(sceneOpen = true, cooldownMs = 4000, share = 1) {
    nudgeShare = share;
    const r = rig(true);
    const nudges = createNudgeLimiter(r.clock.now, { cooldownMs, perMinute: 6 });
    r.toy.setStatus({ connection: "connected" });
    const info = console.info;
    console.info = () => undefined;
    const off = knockOnEdge({ edging: r.edging, share: () => share, nudges, nudgeAll: () => r.manager.nudgeAll(), sceneOpen: () => sceneOpen });
    return { ...r, off, restore: () => (console.info = info) };
  }
  const nudgesOf = (d: FakeDevice) => d.calls.filter((c) => c === "nudge").length;

  it("nudges the e-stim device when an edge is taken, although the output is held", () => {
    const r = knocking();
    r.feed(CALM);
    assert.equal(nudgesOf(r.toy), 0);
    r.feed(SQUEEZE);
    r.restore();
    assert.equal(r.edges.length, 1);
    assert.equal(r.gains.gain(), 0, "the output is held");
    assert.equal(nudgesOf(r.toy), 1, "and the nudge still went out");
  });

  it("nudges on the approach instead, when the level is below the edge", () => {
    const r = knocking(true, 4000, 0.25);
    r.feed(CALM);
    r.feed([1, 1.6, 2.2, 1.6, 1]); // one contraction: 15 per minute, over a quarter of the threshold, under the edge
    assert.equal(r.edges.length, 0);
    assert.equal(nudgesOf(r.toy), 1);
    r.feed(SQUEEZE);
    r.restore();
    assert.equal(r.edges.length, 1);
    assert.equal(nudgesOf(r.toy), 1, "the edge itself adds none");
  });

  it("gives no nudge at level 0", () => {
    const r = knocking(true, 4000, 0);
    r.feed(CALM);
    r.feed(SQUEEZE);
    r.restore();
    assert.equal(r.edges.length, 1);
    assert.equal(nudgesOf(r.toy), 0);
  });

  it("keeps to the nudge limits: a second edge inside the nudge cooldown gets none", () => {
    const r = knocking(true, 30_000);
    r.feed(CALM);
    r.feed(SQUEEZE);
    r.feed(new Array<number>(80).fill(1));
    r.feed(SQUEEZE);
    r.restore();
    assert.equal(r.edges.length, 2);
    assert.equal(nudgesOf(r.toy), 1);
  });

  it("doesn't nudge without an open scene, nor after it is switched off", () => {
    const closed = knocking(false);
    closed.feed(CALM);
    closed.feed(SQUEEZE);
    closed.restore();
    assert.equal(closed.edges.length, 1);
    assert.equal(nudgesOf(closed.toy), 0);
    const r = knocking();
    r.off();
    r.feed(CALM);
    r.feed(SQUEEZE);
    r.restore();
    assert.equal(nudgesOf(r.toy), 0);
  });
});

describe("edging settings", () => {
  it("default to the tag “edging”, 20 per minute over 15 s, 3 s and 30 s, and are read leniently", () => {
    assert.deepEqual(
      {
        e: DEFAULT_SETTINGS.edgingTag,
        d: DEFAULT_SETTINGS.edgingDensity,
        w: DEFAULT_SETTINGS.edgingWindowSec,
        c: DEFAULT_SETTINGS.edgingCooldownSec,
        r: DEFAULT_SETTINGS.edgingRampSec,
      },
      { e: "edging", d: 20, w: 15, c: 3, r: 30 },
    );
    const s = parseSettings({ edgingTag: "  Denial ", edgingDensity: "12,5", edgingWindowSec: 1, edgingCooldownSec: -4, edgingRampSec: 99999 });
    assert.equal(s.edgingTag, "Denial");
    assert.equal(parseSettings({ edgingTag: "" }).edgingTag, "", "cleared: no scene by tag");
    assert.equal(s.edgingDensity, 12.5);
    assert.equal(s.edgingWindowSec, 3);
    assert.equal(parseSettings({ edgingWindowSec: 600 }).edgingWindowSec, 60);
    assert.equal(s.edgingCooldownSec, 0);
    assert.equal(s.edgingRampSec, 600);
    assert.equal(parseSettings({ edgingDensity: 0 }).edgingDensity, 2, "never 0: everything would count as the edge");
    assert.equal(parseSettings({ edgingDensity: "x" }).edgingDensity, 20);
    assert.equal(parseSettings({ edgingThreshold: 4 }).edgingDensity, 20, "0.5's arousal threshold is on another scale: ignored");
  });

  it("are summarized on the devices page", () => {
    const rows = new Map(settingsRows(DEFAULT_SETTINGS));
    assert.match(rows.get("Edging")!, /^in scenes tagged “edging”: edge at 20 contractions per minute \(over 15 s\), nudge at 80 % of it, slows to 0.5×, 3 s cooldown, 30 s back up/);
    assert.match(new Map(settingsRows({ ...DEFAULT_SETTINGS, edgingTag: "" })).get("Edging")!, /^only in scenes that switch it on/);
  });
});

describe("low batteries", () => {
  const entry = (name: string, status: ToySyncStatus["devices"][number]["status"]) => ({ instanceId: name, name, kind: "civet" as const, id: name, added: true, status });
  it("are pointed out for connected devices, sensors and toys alike", () => {
    const entries = [
      entry("Civet", { connection: "connected", battery: 12, sensor: { pressure: 1 } }),
      entry("Coyote", { connection: "connected", battery: LOW_BATTERY_PERCENT }),
      entry("Lush", { connection: "connected", battery: 55 }),
      entry("Old", { connection: "disconnected", battery: 3 }),
      entry("Stroker", { connection: "connected" }),
    ];
    assert.deepEqual(batteryWarnings(entries, (e) => e.name), [
      "Civet: battery at 12 %. Charge it before a long session.",
      "Coyote: battery at 20 %. Charge it before a long session.",
    ]);
    assert.equal(batteryLow({ connection: "connected", battery: 21 }), false);
    assert.equal(batteryLow({ connection: "connected" }), false);
  });

  it("a sensor reading above the recommended inflation pressure is pointed out", () => {
    const entries = [
      entry("Civet", { connection: "connected", sensor: { pressure: 60.1 } }),
      entry("At the limit", { connection: "connected", sensor: { pressure: 60 } }),
      entry("No reading", { connection: "connected", sensor: { pressure: null } }),
      entry("Gone", { connection: "disconnected", sensor: { pressure: 80 } }),
      entry("Coyote", { connection: "connected" }),
    ];
    assert.deepEqual(pressureWarnings(entries, (e) => e.name), [
      "Civet: pressure above 60 kPa, the most the sensor's maker recommends. Let some air out.",
    ]);
  });
});
