// The edging controller: when it is armed, how the output fades and stops at
// the edge, the cooldown and the ramp back, what happens without a sensor,
// and what it reports.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  COOLDOWN_JITTER_MS,
  createEdgingController,
  HOLDOFF_MS,
  SENSOR_STALE_MS,
  REARM_SHARE,
  type ApproachEvent,
  type EdgeEvent,
  type EdgingSettings,
  type OrgasmEvent,
} from "../../src/edging/controller.ts";
import { arousalShare, edgingNote, suggestedThreshold } from "../../src/edging/view.ts";
import { FakeClock } from "../fakes/clock.ts";

function rig(initial: Partial<EdgingSettings> = {}, random = 0) {
  const clock = new FakeClock();
  let settings: EdgingSettings = { enabled: true, threshold: 4, cooldownMs: 3000, rampMs: 10_000, nudgeShare: 1, ...initial };
  let playing = true;
  const gains: (number | null)[] = [];
  const holds: boolean[] = [];
  const c = createEdgingController({
    now: clock.now,
    timers: clock,
    random: () => random,
    settings: () => settings,
    playing: () => playing,
    setGain: (g) => {
      if (gains.at(-1) !== g) gains.push(g);
    },
    setHeld: (h) => {
      if (holds.at(-1) !== h) holds.push(h);
    },
  });
  const edges: EdgeEvent[] = [];
  c.onEdge((e) => edges.push(e));
  const approaches: ApproachEvent[] = [];
  c.onApproach((e) => approaches.push(e));
  const orgasms: OrgasmEvent[] = [];
  c.onOrgasm((e) => orgasms.push(e));
  /** readings every 100 ms */
  const feed = (values: number[]) => {
    for (const v of values) {
      c.reading(v, clock.t);
      clock.advance(100);
    }
  };
  /** a calm sensor for `ms` */
  const calm = (ms: number, p = 1) => feed(new Array<number>(Math.round(ms / 100)).fill(p));
  /** one contraction of `height` kPa */
  const squeeze = (height: number) => feed([1, 1 + height / 2, 1 + height, 1 + height / 2, 1]);
  return {
    clock, c, gains, holds, edges, approaches, orgasms, feed, calm, squeeze,
    set: (patch: Partial<EdgingSettings>) => {
      settings = { ...settings, ...patch };
      c.refresh();
    },
    setPlaying: (v: boolean) => (playing = v),
    gain: () => gains.at(-1),
    held: () => holds.at(-1) ?? false,
  };
}

describe("edging: when it applies", () => {
  it("is off without the setting and without a plugin, and puts no gain on the output", () => {
    const r = rig({ enabled: false });
    r.c.refresh();
    r.squeeze(6);
    assert.equal(r.c.status().armed, false);
    assert.equal(r.c.status().phase, "off");
    assert.deepEqual(r.gains, [null]);
    assert.equal(r.held(), false);
    assert.ok(r.c.status().arousal > 0, "the arousal is tracked all the same");
    assert.equal(r.clock.pending, 0, "no timer while off");
  });

  it("is armed by the setting, by a plugin that denies release, and off while every plugin allows it", () => {
    const r = rig({ enabled: false });
    r.calm(300);
    assert.equal(r.c.setAllow("skilltree", false), true);
    assert.equal(r.c.status().armed, true);
    r.c.setAllow("skilltree", true);
    assert.equal(r.c.status().armed, false);
    r.set({ enabled: true });
    assert.equal(r.c.status().armed, false, "what the plugin says wins over the setting");
    r.c.setAllow("other", false);
    assert.equal(r.c.status().armed, true, "one denial is enough");
    r.c.setAllow("other", null);
    r.c.setAllow("skilltree", null);
    assert.equal(r.c.status().armed, true, "nobody speaks: the setting decides");
    r.set({ enabled: false });
    assert.equal(r.c.status().armed, false);
    assert.equal(r.gain(), null);
  });

  it("rejects requests without a source or a yes / no", () => {
    const r = rig({ enabled: false });
    assert.equal(r.c.setAllow("", false), false);
    assert.equal(r.c.setAllow(undefined, false), false);
    assert.equal(r.c.setAllow("x", "no"), false);
    assert.equal(r.c.setAllow("x", undefined), false);
    assert.equal(r.c.status().armed, false);
  });
});

describe("edging: the output", () => {
  it("is full while calm, fades as arousal climbs and is 0 at the edge", () => {
    const r = rig();
    r.calm(500);
    assert.equal(r.gain(), 1);
    assert.equal(r.c.status().phase, "running");
    r.squeeze(2); // half the threshold
    const g = r.gain()!;
    assert.ok(g > 0.3 && g < 0.75, `gain ${g}`);
    assert.equal(r.edges.length, 0);
    r.calm(8000);
    assert.equal(r.gain(), 1, "back to full once the arousal has faded");
  });

  it("stops everything at the edge, holds for the cooldown, then ramps back up", () => {
    const r = rig();
    r.calm(500);
    r.squeeze(6);
    assert.equal(r.c.status().phase, "cooldown");
    assert.equal(r.gain(), 0);
    assert.equal(r.held(), true, "the devices the gain doesn't reach are held");
    assert.equal(r.edges.length, 1);
    assert.equal(r.edges[0]!.edges, 1);
    assert.ok(r.edges[0]!.arousal > 4);
    r.calm(2500);
    assert.equal(r.c.status().phase, "cooldown");
    r.calm(1000);
    assert.equal(r.c.status().phase, "resuming");
    assert.equal(r.held(), false);
    assert.ok(r.gain()! < 0.2, `gain ${r.gain()} just after resuming`);
    r.calm(5000);
    const mid = r.gain()!;
    assert.ok(mid > 0.4 && mid < 0.7, `gain ${mid} half way up`);
    r.calm(5500);
    assert.equal(r.gain(), 1);
    assert.equal(r.c.status().phase, "running");
    for (let i = 1; i < r.gains.length; i++) assert.ok(r.gains[i]! >= 0 && r.gains[i]! <= 1);
  });

  it("starts the cooldown over while the arousal stays above the edge, and adds a random extra", () => {
    const r = rig({}, 0.999);
    r.calm(500);
    r.squeeze(6);
    const start = r.clock.t;
    // keeps clenching for 4 s
    for (let i = 0; i < 5; i++) r.squeeze(6);
    assert.equal(r.c.status().phase, "cooldown");
    assert.equal(r.edges.length, 1, "one edge, however long it lasts");
    let waited = 0;
    while (r.c.status().phase === "cooldown" && waited < 20_000) {
      r.calm(100);
      waited += 100;
    }
    assert.ok(r.clock.t - start > 3000 + 2000, "longer than one cooldown");
    assert.ok(waited >= 3000 + COOLDOWN_JITTER_MS - 200, `waited ${waited} ms after the last squeeze`);
  });

  it("takes no edge right after resuming, nor while the video isn't playing", () => {
    const r = rig({ cooldownMs: 0, rampMs: 0 });
    r.calm(500);
    r.setPlaying(false);
    r.squeeze(6);
    assert.equal(r.edges.length, 0, "paused: nothing to hold back");
    assert.equal(r.gain(), 0, "but the output would be 0 anyway");
    r.setPlaying(true);
    r.calm(200);
    assert.equal(r.edges.length, 1);
    // cooldown 0: resumes at once; arousal is still high, but inside the hold-off no edge is taken
    r.calm(HOLDOFF_MS - 300);
    assert.equal(r.edges.length, 1);
  });

  it("holds everything while there is no sensor reading, and comes back up when it returns", () => {
    const r = rig();
    r.c.refresh();
    assert.equal(r.c.status().phase, "no-sensor");
    assert.equal(r.gain(), 0);
    assert.equal(r.held(), true);
    r.calm(300);
    assert.equal(r.c.status().phase, "resuming", "from 0 again, not at full at once");
    r.calm(11_000);
    assert.equal(r.gain(), 1);
    // the sensor dies
    r.clock.advance(SENSOR_STALE_MS + 200);
    assert.equal(r.c.status().phase, "no-sensor");
    assert.equal(r.gain(), 0);
    assert.equal(r.held(), true);
    assert.equal(edgingNote(r.c.status())!.attention, true);
    r.set({ enabled: false });
    assert.equal(r.held(), false);
    assert.equal(r.gain(), null);
  });

  it("applies at once when release ends while already over the edge", () => {
    const r = rig({ enabled: false });
    r.c.setAllow("skilltree", true);
    r.calm(500);
    r.squeeze(6);
    assert.equal(r.gain(), null, "release allowed: nothing is held");
    assert.equal(r.edges.length, 0);
    r.c.setAllow("skilltree", false);
    assert.equal(r.c.status().phase, "cooldown");
    assert.equal(r.gain(), 0);
    assert.equal(r.edges.length, 1);
  });

  it("counts edges since it was armed", () => {
    const r = rig({ cooldownMs: 500, rampMs: 0 });
    r.calm(500);
    r.squeeze(6);
    r.calm(6000);
    r.squeeze(6);
    assert.deepEqual(r.edges.map((e) => e.edges), [1, 2]);
    assert.equal(r.c.status().edges, 2);
    r.set({ enabled: false });
    r.calm(8000);
    r.set({ enabled: true });
    assert.equal(r.c.status().edges, 0);
  });

  it("reports an orgasm with whether it was allowed", () => {
    const r = rig({ enabled: false });
    r.calm(3000);
    for (let i = 0; i < 8; i++) r.feed([3.5, 4.5, 6, 4.5, 3.5, 3.5, 3.5, 3.5]);
    assert.equal(r.orgasms.length, 1);
    assert.deepEqual({ allowed: r.orgasms[0]!.allowed, rhythmic: r.orgasms[0]!.rhythmic }, { allowed: true, rhythmic: true });
    const denied = rig();
    denied.calm(3000);
    for (let i = 0; i < 8; i++) denied.feed([3.5, 4.5, 6, 4.5, 3.5, 3.5, 3.5, 3.5]);
    assert.equal(denied.orgasms.length, 1);
    assert.equal(denied.orgasms[0]!.allowed, false);
  });

  it("stops its timer when disposed", () => {
    const r = rig();
    r.calm(300);
    assert.ok(r.clock.pending > 0);
    r.c.dispose();
    assert.equal(r.clock.pending, 0);
  });
});

describe("edging in words", () => {
  const base = { armed: true, arousal: 1, threshold: 4, gain: 0.75, edges: 0, peak: 1 } as const;
  it("says what it is doing", () => {
    assert.equal(edgingNote(undefined), undefined);
    assert.equal(edgingNote({ ...base, armed: false, phase: "off" }), undefined);
    assert.equal(edgingNote({ ...base, phase: "running" })!.text, "Edging: arousal 25 % of the edge.");
    assert.equal(edgingNote({ ...base, phase: "cooldown", gain: 0, edges: 2 })!.text, "Edging: at the edge, holding (2 edges).");
    assert.equal(edgingNote({ ...base, phase: "resuming", gain: 0.4, edges: 1 })!.text, "Edging: coming back, output at 40 % (1 edge).");
    assert.match(edgingNote({ ...base, phase: "no-sensor", gain: 0 })!.text, /no reading.*charged/);
    assert.equal(arousalShare({ ...base, phase: "running", arousal: 9 }), 1);
    assert.equal(arousalShare({ ...base, phase: "running", threshold: 0 }), 0);
  });
});

describe("the approach to an edge", () => {
  it("is reported once per climb, at the configured share of the threshold", () => {
    const r = rig({ threshold: 10, nudgeShare: 0.5 });
    r.calm(500);
    r.squeeze(3);
    assert.equal(r.approaches.length, 0);
    r.squeeze(4);
    assert.equal(r.approaches.length, 1);
    assert.equal(r.approaches[0]!.share, 0.5);
    assert.ok(r.approaches[0]!.arousal >= 5);
    assert.equal(r.edges.length, 0);
    // still up there: not again
    r.squeeze(3);
    assert.equal(r.approaches.length, 1);
    // calmed below the re-arm level, then up again: once more
    r.calm(8000);
    assert.ok(r.c.status().arousal < 5 * REARM_SHARE);
    r.squeeze(6);
    assert.equal(r.approaches.length, 2);
  });

  it("isn't reported at share 0 or 1, while paused, or while edging is off", () => {
    for (const nudgeShare of [0, 1]) {
      const r = rig({ threshold: 10, nudgeShare });
      r.calm(500);
      r.squeeze(8);
      assert.equal(r.approaches.length, 0);
    }
    const paused = rig({ threshold: 10, nudgeShare: 0.5 });
    paused.setPlaying(false);
    paused.calm(500);
    paused.squeeze(8);
    assert.equal(paused.approaches.length, 0);
    const off = rig({ threshold: 10, nudgeShare: 0.5, enabled: false });
    off.calm(500);
    off.squeeze(8);
    assert.equal(off.approaches.length, 0);
  });
});

describe("the highest arousal", () => {
  it("is kept, also while edging is off, until it is reset", () => {
    const r = rig({ enabled: false, threshold: 10 });
    r.calm(500);
    r.squeeze(6);
    const peak = r.c.status().peak;
    assert.ok(peak > 4 && peak <= 6, String(peak));
    r.calm(8000);
    assert.equal(r.c.status().peak, peak);
    r.c.resetPeak();
    assert.equal(r.c.status().peak, 0);
  });

  it("suggests a threshold a little under it", () => {
    assert.equal(suggestedThreshold(0, 0.2, 200), undefined);
    assert.equal(suggestedThreshold(0.1, 0.2, 200), undefined);
    assert.equal(suggestedThreshold(6.04, 0.2, 200), 5.4);
    assert.equal(suggestedThreshold(0.2, 0.2, 200), 0.2);
    assert.equal(suggestedThreshold(1000, 0.2, 200), 200);
  });
});
