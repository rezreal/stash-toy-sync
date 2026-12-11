// The edging controller: when it is armed, how the output fades and stops at
// the edge, the cooldown and the ramp back, what happens without a sensor,
// and what it reports. The rig's window is 6 s, so a fresh contraction adds
// 10 per minute; the threshold is 20: two quick ones come close, three are
// the edge.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  COOLDOWN_JITTER_MS,
  createEdgingController,
  HOLDOFF_MS,
  SENSOR_STALE_MS,
  PAUSE_APPROACH_RATE,
  REARM_SHARE,
  slowestOf,
  type ApproachEvent,
  type EdgeEvent,
  type EdgingSettings,
  type OrgasmEvent,
} from "../../src/edging/controller.ts";
import { densityShare, edgingNote, slowestOptions, slowestText, suggestedThreshold } from "../../src/edging/view.ts";
import { FakeClock } from "../fakes/clock.ts";

function rig(initial: Partial<EdgingSettings> = {}, random = 0) {
  const clock = new FakeClock();
  let settings: EdgingSettings = { active: true, threshold: 20, windowMs: 6000, cooldownMs: 3000, rampMs: 10_000, nudgeShare: 1, slowest: 1, ...initial };
  let playing = true;
  const gains: (number | null)[] = [];
  const rates: (number | null)[] = [];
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
    setRate: (r) => {
      if (rates.at(-1) !== r) rates.push(r);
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
  /** one contraction (3 kPa, 0.5 s; it counts on the fourth reading) */
  const squeeze = () => feed([1, 2.5, 4, 2.5, 1]);
  /** `n` contractions 0.7 s apart */
  const burst = (n: number) => {
    for (let i = 0; i < n; i++) {
      squeeze();
      calm(200);
    }
  };
  return {
    clock, c, gains, rates, holds, edges, approaches, orgasms, feed, calm, squeeze, burst,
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
  it("is off outside an edging scene, and puts no gain on the output", () => {
    const r = rig({ active: false });
    r.c.refresh();
    r.burst(3);
    assert.equal(r.c.status().armed, false);
    assert.equal(r.c.status().phase, "off");
    assert.deepEqual(r.gains, [null]);
    assert.equal(r.held(), false);
    assert.ok(r.c.status().density > 0, "the density is tracked all the same");
    assert.equal(r.c.status().contractions, 3);
    assert.equal(r.clock.pending, 0, "no timer while off");
  });

  it("is armed in an edging scene unless the plugins that spoke allow release, and never outside one", () => {
    const r = rig({ active: false });
    r.calm(300);
    assert.equal(r.c.setAllow("skilltree", false), true);
    assert.equal(r.c.status().armed, false, "outside an edging scene a plugin's denial arms nothing");
    r.set({ active: true });
    assert.equal(r.c.status().armed, true, "what it said applies once the scene is an edging scene");
    r.c.setAllow("skilltree", true);
    assert.equal(r.c.status().armed, false, "a plugin allows release for a while");
    r.c.setAllow("other", false);
    assert.equal(r.c.status().armed, true, "one denial is enough");
    r.c.setAllow("other", null);
    r.c.setAllow("skilltree", null);
    assert.equal(r.c.status().armed, true, "nobody speaks: denied in an edging scene");
    r.set({ active: false });
    assert.equal(r.c.status().armed, false);
    assert.equal(r.gain(), null);
  });

  it("rejects requests without a source or a yes / no", () => {
    const r = rig({ active: false });
    assert.equal(r.c.setAllow("", false), false);
    assert.equal(r.c.setAllow(undefined, false), false);
    assert.equal(r.c.setAllow("x", "no"), false);
    assert.equal(r.c.setAllow("x", undefined), false);
    assert.equal(r.c.status().armed, false);
  });
});

describe("edging: the output", () => {
  it("is full while calm and up to half the threshold, then fades toward the edge", () => {
    const r = rig();
    r.calm(500);
    assert.equal(r.gain(), 1);
    assert.equal(r.c.status().phase, "running");
    r.squeeze(); // 10 per minute: half the threshold
    assert.equal(r.gain(), 1);
    r.calm(200);
    r.squeeze(); // about 19
    const g = r.gain()!;
    assert.ok(g > 0 && g < 0.5, `gain ${g}`);
    assert.equal(r.edges.length, 0);
    r.calm(8000);
    assert.equal(r.gain(), 1, "back to full once the contractions thinned out");
  });

  it("counts how often, not how hard", () => {
    const light = rig();
    const hard = rig();
    light.calm(500);
    hard.calm(500);
    light.feed([1, 1.3, 1.6, 1.3, 1]);
    hard.feed([1, 5, 9, 5, 1]);
    assert.equal(light.c.status().density, hard.c.status().density);
    assert.equal(light.c.status().density, 9.7);
  });

  it("stops everything at the edge, holds for the cooldown, then ramps back up", () => {
    const r = rig();
    r.calm(500);
    r.burst(3);
    assert.equal(r.c.status().phase, "cooldown");
    assert.equal(r.gain(), 0);
    assert.equal(r.held(), true, "the devices the gain doesn't reach are held");
    assert.equal(r.edges.length, 1);
    assert.equal(r.edges[0]!.edges, 1);
    assert.ok(r.edges[0]!.density > 20);
    // over 20 for about 1.7 s more, then the 3 s cooldown
    r.calm(2500);
    assert.equal(r.c.status().phase, "cooldown");
    r.calm(2500);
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

  it("starts the cooldown over while the density stays above the edge, and adds a random extra", () => {
    const r = rig({}, 0.999);
    r.calm(500);
    r.burst(3);
    const start = r.clock.t;
    // keeps contracting for 4 s
    r.burst(6);
    assert.equal(r.c.status().phase, "cooldown");
    assert.equal(r.edges.length, 1, "one edge, however long it lasts");
    let waited = 0;
    while (r.c.status().phase === "cooldown" && waited < 20_000) {
      r.calm(100);
      waited += 100;
    }
    assert.ok(r.clock.t - start > 3000 + 2000, "longer than one cooldown");
    assert.ok(waited >= 3000 + COOLDOWN_JITTER_MS - 200, `waited ${waited} ms after the last contraction`);
  });

  it("takes no edge right after resuming, nor while the video isn't playing", () => {
    const r = rig({ cooldownMs: 0, rampMs: 0 });
    r.calm(500);
    r.setPlaying(false);
    r.burst(3);
    assert.equal(r.edges.length, 0, "paused: nothing to hold back");
    assert.equal(r.gain(), 0, "but the output would be 0 anyway");
    r.setPlaying(true);
    r.calm(200);
    assert.equal(r.edges.length, 1);
    // cooldown 0: resumes at once; the density is still high, but inside the hold-off no edge is taken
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
    r.set({ active: false });
    assert.equal(r.held(), false);
    assert.equal(r.gain(), null);
  });

  it("applies at once when release ends while already over the edge", () => {
    const r = rig();
    r.c.setAllow("skilltree", true);
    r.calm(500);
    r.burst(3);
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
    r.burst(3);
    r.calm(6000);
    r.burst(3);
    assert.deepEqual(r.edges.map((e) => e.edges), [1, 2]);
    assert.equal(r.c.status().edges, 2);
    r.set({ active: false });
    r.calm(8000);
    r.set({ active: true });
    assert.equal(r.c.status().edges, 0);
  });

  it("reports an orgasm with whether it was allowed", () => {
    const r = rig({ active: false });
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
  const base = { armed: true, density: 5, threshold: 20, gain: 0.75, edges: 0, peak: 5, contractions: 3, rate: 1 } as const;
  it("says what it is doing", () => {
    assert.equal(edgingNote(undefined), undefined);
    assert.equal(edgingNote({ ...base, armed: false, phase: "off" }), undefined);
    assert.equal(edgingNote({ ...base, phase: "running" })!.text, "Edging: 5 of 20 contractions per minute.");
    assert.equal(edgingNote({ ...base, phase: "cooldown", gain: 0, edges: 2 })!.text, "Edging: at the edge, holding (2 edges).");
    assert.equal(edgingNote({ ...base, phase: "resuming", gain: 0.4, edges: 1 })!.text, "Edging: coming back, output at 40 % (1 edge).");
    assert.match(edgingNote({ ...base, phase: "no-sensor", gain: 0 })!.text, /no reading.*charged/);
    assert.equal(densityShare({ ...base, phase: "running" }), 0.25);
    assert.equal(densityShare({ ...base, phase: "running", density: 40 }), 1);
    assert.equal(densityShare({ ...base, phase: "running", threshold: 0 }), 0);
  });
});

describe("the approach to an edge", () => {
  it("is reported once per climb, at the configured share of the threshold", () => {
    const r = rig({ nudgeShare: 0.6 });
    r.calm(500);
    r.squeeze(); // 10: under the nudge level (12)
    assert.equal(r.approaches.length, 0);
    r.calm(200);
    r.squeeze(); // about 19
    assert.equal(r.approaches.length, 1);
    assert.equal(r.approaches[0]!.share, 0.6);
    assert.ok(r.approaches[0]!.density >= 12);
    assert.equal(r.edges.length, 0);
    // still up there: not again
    r.calm(1000);
    assert.equal(r.approaches.length, 1);
    // calmed below the re-arm level, then up again: once more
    r.calm(20_000);
    assert.ok(r.c.status().density < 12 * REARM_SHARE);
    r.burst(2);
    assert.equal(r.approaches.length, 2);
  });

  it("isn't reported at share 0 or 1, while paused, or while edging is off", () => {
    for (const nudgeShare of [0, 1]) {
      const r = rig({ nudgeShare });
      r.calm(500);
      r.burst(3);
      assert.equal(r.approaches.length, 0);
    }
    const paused = rig({ nudgeShare: 0.5 });
    paused.setPlaying(false);
    paused.calm(500);
    paused.burst(3);
    assert.equal(paused.approaches.length, 0);
    const off = rig({ nudgeShare: 0.5, active: false });
    off.calm(500);
    off.burst(3);
    assert.equal(off.approaches.length, 0);
  });
});

describe("the highest density", () => {
  it("is kept with the contractions counted, also while edging is off, until it is reset", () => {
    const r = rig({ active: false });
    r.calm(500);
    r.burst(2);
    const peak = r.c.status().peak;
    assert.ok(peak > 15 && peak <= 20, String(peak));
    assert.equal(r.c.status().contractions, 2);
    r.calm(8000);
    assert.equal(r.c.status().peak, peak);
    r.c.resetPeak();
    assert.equal(r.c.status().peak, 0);
    assert.equal(r.c.status().contractions, 0);
    r.burst(1);
    assert.equal(r.c.status().contractions, 1);
  });

  it("suggests a threshold a little under it, in whole contractions per minute", () => {
    assert.equal(suggestedThreshold(0, 2, 200), undefined);
    assert.equal(suggestedThreshold(1, 2, 200), undefined);
    assert.equal(suggestedThreshold(23.4, 2, 200), 21);
    assert.equal(suggestedThreshold(2, 2, 200), 2);
    assert.equal(suggestedThreshold(1000, 2, 200), 200);
  });
});

describe("slowing down near the edge", () => {
  const minOf = (xs: (number | null)[]) => Math.min(...xs.filter((x): x is number => x !== null));

  it("eases the video from 1 toward the slowest rate as the density approaches the threshold", () => {
    const r = rig({ nudgeShare: 0.5, slowest: 0.5 });
    r.calm(500);
    assert.equal(r.c.status().rate, 1, "calm: full speed");
    r.squeeze(); // 10: the approach level, not past it
    assert.equal(r.c.status().rate, 1);
    r.calm(200);
    r.squeeze(); // about 19: well into the approach
    r.calm(300);
    const rate = r.c.status().rate;
    assert.ok(rate < 1 && rate > 0.5, String(rate));
    assert.equal(r.edges.length, 0);
    // calm again: back to full speed
    r.calm(10_000);
    assert.equal(r.c.status().rate, 1);
  });

  it("holds the slowest rate through the cooldown and ramps it back with the output", () => {
    const r = rig({ slowest: 0.5, cooldownMs: 3000, rampMs: 10_000 });
    r.calm(500);
    r.burst(3);
    assert.equal(r.edges.length, 1);
    r.calm(1000);
    assert.equal(r.c.status().phase, "cooldown");
    assert.equal(r.c.status().rate, 0.5);
    r.calm(4000);
    assert.equal(r.c.status().phase, "resuming");
    const early = r.c.status().rate;
    assert.ok(early >= 0.5 && early < 0.7, String(early));
    r.calm(6000);
    const later = r.c.status().rate;
    assert.ok(later > early && later < 1, String(later));
    r.calm(5000);
    assert.equal(r.c.status().rate, 1);
    assert.ok(minOf(r.rates) >= 0.5);
  });

  it("changes the rate at most 1 per second, in steps of 0.05", () => {
    const r = rig({ slowest: 0.1, cooldownMs: 1000, rampMs: 0 });
    r.calm(500);
    r.burst(3);
    const seen = r.rates.filter((x): x is number => x !== null);
    for (let i = 1; i < seen.length; i++) assert.ok(Math.abs(seen[i]! - seen[i - 1]!) <= 0.1 + 1e-9, `${seen[i - 1]} -> ${seen[i]}`);
    for (const x of seen) assert.equal(Math.round(x * 20) / 20, x);
  });

  it("pauses at the edge with slowest 0, slowing to PAUSE_APPROACH_RATE before", () => {
    const r = rig({ nudgeShare: 0.5, slowest: 0, cooldownMs: 2000, rampMs: 4000 });
    r.calm(500);
    r.squeeze();
    r.calm(200);
    r.squeeze();
    r.calm(300);
    assert.ok(r.c.status().rate > PAUSE_APPROACH_RATE && r.c.status().rate < 1);
    r.burst(2);
    assert.equal(r.edges.length, 1);
    r.calm(200);
    assert.equal(r.c.status().rate, 0, "paused");
    r.setPlaying(false); // the video is paused now
    r.calm(6500);
    assert.equal(r.c.status().phase, "resuming");
    assert.ok(r.c.status().rate >= PAUSE_APPROACH_RATE, "resumes slow, not paused");
  });

  it("leaves the speed alone with slowest 1, without a sensor and while off", () => {
    const none = rig({ slowest: 1 });
    none.calm(500);
    none.burst(3);
    assert.equal(none.edges.length, 1);
    assert.ok(none.rates.every((x) => x === 1 || x === null));
    const lost = rig({ slowest: 0.5 });
    lost.calm(500);
    lost.clock.advance(5000);
    assert.equal(lost.c.status().phase, "no-sensor");
    assert.equal(lost.c.status().rate, 1);
    const off = rig({ active: false, slowest: 0.5 });
    off.calm(500);
    off.burst(3);
    assert.ok(off.rates.every((x) => x === null), "never touches the speed");
  });

  it("reads the slowest value and says it in words", () => {
    assert.equal(slowestOf(2), 1);
    assert.equal(slowestOf(Number.NaN), 1);
    assert.equal(slowestOf(-1), 0);
    assert.equal(slowestOf(0.01), 0.0625);
    assert.equal(slowestText(1), "no slowdown");
    assert.equal(slowestText(0), "pause at the edge");
    assert.equal(slowestText(0.5), "slows to 0.5×");
    const opts = slowestOptions(0.5, 0.4);
    assert.equal(opts[0]!.value, "");
    assert.equal(opts[0]!.label, "Plugin setting (slows to 0.5×)");
    assert.ok(opts.some((o) => o.value === "0.4"), "the scene's own value is offered");
    assert.equal(opts.at(-1)!.label, "Pause at the edge");
  });

  it("is in the status line", () => {
    assert.equal(edgingNote({ armed: true, phase: "running", density: 15, threshold: 20, gain: 0.5, edges: 0, peak: 15, contractions: 4, rate: 0.6 })!.text, "Edging: 15 of 20 contractions per minute, video at 60 %.");
    assert.equal(edgingNote({ armed: true, phase: "cooldown", density: 25, threshold: 20, gain: 0, edges: 1, peak: 25, contractions: 6, rate: 0 })!.text, "Edging: at the edge, holding, video paused (1 edge).");
  });
});
