// Contractions: what counts as one, how the minimum height follows them, and
// the density in contractions per minute.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createContractionTracker, MAX_RISE_MS, NOISE_FLOOR_KPA, type Contraction } from "../../src/edging/contractions.ts";

const near = (a: number, b: number, eps: number) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b} (±${eps})`);

/** a tracker fed readings 100 ms apart; returns what was counted */
function rig() {
  const c = createContractionTracker();
  let t = 0;
  const found: Contraction[] = [];
  const feed = (values: number[]) => {
    for (const v of values) {
      const got = c.sample(v, t);
      if (got) found.push(got);
      t += 100;
    }
  };
  const calm = (ms: number, p = 1) => feed(new Array<number>(Math.round(ms / 100)).fill(p));
  const squeeze = (height: number) => feed([1, 1 + height / 2, 1 + height, 1 + height / 2, 1]);
  return { c, found, feed, calm, squeeze, now: () => t };
}

describe("contractions", () => {
  it("counts a rise and fall once, on the fall, with its height", () => {
    const r = rig();
    r.calm(1000);
    r.feed([1, 2, 3]);
    assert.equal(r.found.length, 0, "not while rising");
    r.feed([2]);
    assert.equal(r.found.length, 1);
    near(r.found[0]!.height, 2, 1e-9);
    r.calm(1000);
    assert.equal(r.c.count(), 1);
  });

  it("counts a squeeze held for seconds once", () => {
    const r = rig();
    r.calm(1000);
    r.feed([2, 3, ...new Array<number>(50).fill(3.1), 1]);
    assert.equal(r.found.length, 1);
  });

  it("ignores noise, slow drift and a rise that never comes down", () => {
    const r = rig();
    r.feed([5, 5.1, 5, 5.2, 5.1, 5.3, 5.2, 5.1]);
    assert.equal(r.found.length, 0, "under the noise floor");
    // a slow climb, 0.05 kPa per reading: never 0.4 above the last 4 s, and no fall
    r.feed(Array.from({ length: 60 }, (_, i) => 5 + i * 0.005));
    assert.equal(r.found.length, 0);
    // up and held past MAX_RISE_MS: dropped, so its release counts nothing
    r.calm(5000, 5);
    r.feed([6, 7, ...new Array<number>(Math.ceil(MAX_RISE_MS / 100) + 2).fill(7), 5]);
    assert.equal(r.found.length, 0);
  });

  it("needs a fall by half of the rise", () => {
    const r = rig();
    r.calm(1000);
    r.feed([3, 2.2, 3, 2.1]); // rose 2, fell 0.8 then 0.9: not yet
    assert.equal(r.found.length, 0);
    r.feed([1.9]);
    assert.equal(r.found.length, 1);
  });

  it("counts two contractions closer than 0.3 s as one", () => {
    const r = rig();
    r.calm(1000);
    r.feed([3, 1.5, 3, 1]); // falls at 100 ms and 300 ms: 200 ms apart
    assert.equal(r.found.length, 1);
  });

  it("raises the minimum height with the contractions, so the small ones stop counting", () => {
    const r = rig();
    r.calm(500);
    assert.equal(r.c.minHeight(), NOISE_FLOOR_KPA);
    assert.equal(r.c.typicalHeight(), undefined);
    for (let i = 0; i < 10; i++) {
      r.squeeze(4);
      r.calm(500);
    }
    near(r.c.typicalHeight()!, 4, 1e-9);
    near(r.c.minHeight(), 1, 1e-9);
    const before = r.found.length;
    r.squeeze(0.8);
    r.calm(500);
    assert.equal(r.found.length, before, "0.8 kPa is now under a quarter of the usual 4");
    r.squeeze(1.5);
    r.calm(500);
    assert.equal(r.found.length, before + 1);
  });

  it("weighs a light squeeze as much as a hard one", () => {
    const light = rig();
    const hard = rig();
    for (const [r, h] of [[light, 1], [hard, 8]] as const) {
      for (let i = 0; i < 5; i++) {
        r.squeeze(h);
        r.calm(1500);
      }
    }
    near(light.c.density(light.now(), 15_000), hard.c.density(hard.now(), 15_000), 1e-9);
  });

  it("reads a steady rate per minute, and falls away without contractions", () => {
    const r = rig();
    // one every 2 s (30 per minute) for two minutes
    for (let i = 0; i < 60; i++) {
      r.squeeze(3);
      r.calm(1500);
    }
    const d = r.c.density(r.now(), 15_000);
    near(d, 30, 3);
    // one window later, about e⁻¹ of it is left
    near(r.c.density(r.now() + 15_000, 15_000), d / Math.E, 0.5);
    assert.ok(r.c.density(r.now() + 120_000, 15_000) < 0.01);
  });

  it("responds within a window when they come faster", () => {
    const r = rig();
    for (let i = 0; i < 20; i++) {
      r.squeeze(3);
      r.calm(5500); // 10 per minute
    }
    // read just before the next one is due: the low point of its sawtooth around 10
    near(r.c.density(r.now(), 15_000), 10, 2.5);
    for (let i = 0; i < 15; i++) {
      r.squeeze(3);
      r.calm(1000); // 40 per minute for 22.5 s
    }
    assert.ok(r.c.density(r.now(), 15_000) > 30, `${r.c.density(r.now(), 15_000)}`);
  });

  it("forgets everything on reset", () => {
    const r = rig();
    r.calm(500);
    r.squeeze(3);
    r.c.reset();
    assert.equal(r.c.count(), 0);
    assert.equal(r.c.density(r.now(), 15_000), 0);
    assert.equal(r.c.typicalHeight(), undefined);
  });
});
