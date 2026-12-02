import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createArousalTracker } from "../../src/edging/arousal.ts";
import { createOrgasmDetector, type OrgasmLevels } from "../../src/edging/orgasm.ts";

const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);

/** feeds readings 100 ms apart, starting at t0; returns the time after the last */
function feed(sample: (p: number, at: number) => void, values: number[], t0 = 0): number {
  let t = t0;
  for (const v of values) {
    sample(v, t);
    t += 100;
  }
  return t;
}

describe("arousal", () => {
  it("adds a peak's height above the trough before it, on the first reading past the peak", () => {
    const a = createArousalTracker({ retainPerSecond: 0.99 });
    const s = (p: number, at: number) => a.sample(p, at, 0.4);
    s(2, 0);
    s(3, 100);
    s(5, 200);
    near(a.value(200), 0, 1e-9);
    s(4, 300);
    assert.ok(a.value(300) > 2.9 && a.value(300) <= 3, `${a.value(300)}`);
  });

  it("ignores peaks lower than the minimum, and slow drift", () => {
    const a = createArousalTracker();
    const s = (p: number, at: number) => a.sample(p, at, 0.4);
    let t = feed(s, [5, 5.1, 5, 5.2, 5.1, 5.3, 5.2]);
    assert.equal(a.value(t), 0);
    // a slow climb with no peak adds nothing
    t = feed(s, [5.5, 6, 6.5, 7, 7.5, 8, 8.5, 9], t);
    assert.equal(a.value(t), 0);
  });

  it("decays by the retained share per second, whatever the sample rate", () => {
    const a = createArousalTracker({ retainPerSecond: 0.6 });
    const s = (p: number, at: number) => a.sample(p, at, 0.4);
    feed(s, [0, 4, 0]); // a 4 kPa peak, counted at t = 200
    near(a.value(200), 4);
    near(a.value(1200), 4 * 0.6);
    near(a.value(2200), 4 * 0.36);
    s(0, 700);
    s(0, 1200);
    near(a.value(1200), 4 * 0.6);
  });

  it("adds up contractions that follow each other", () => {
    const a = createArousalTracker();
    const s = (p: number, at: number) => a.sample(p, at, 0.4);
    const one = [0, 1.5, 3, 1.5, 0, 0, 0, 0];
    let t = feed(s, one);
    const single = a.value(t);
    for (let i = 0; i < 5; i++) t = feed(s, one, t);
    assert.ok(a.value(t) > single * 1.5, `${a.value(t)} vs ${single}`);
    a.reset();
    assert.equal(a.value(t), 0);
  });
});

describe("orgasm detection", () => {
  const levels = (arousal: number): OrgasmLevels => ({ arousal, threshold: 4, sustained: 4 / 3, minPeak: 4 / 15 });

  it("detects a rhythm of contractions about 0.8 s apart", () => {
    const d = createOrgasmDetector();
    let t = feed((p, at) => d.sample(p, at, levels(0)), new Array<number>(30).fill(1));
    assert.equal(d.phase(), "idle");
    let found: { rhythmic: boolean } | undefined;
    // on a raised floor (2.5 above the baseline), peaks every 800 ms
    const cycle = [3.5, 4.5, 6, 4.5, 3.5, 3.5, 3.5, 3.5];
    for (let i = 0; i < 8 && !found; i++) {
      t = feed((p, at) => {
        found = d.sample(p, at, levels(4)) ?? found;
      }, cycle, t);
    }
    assert.deepEqual(found, { rhythmic: true });
    assert.equal(d.phase(), "detected");
  });

  it("detects a clench held for five seconds", () => {
    const d = createOrgasmDetector();
    let t = feed((p, at) => d.sample(p, at, levels(0)), new Array<number>(30).fill(1));
    let found: { rhythmic: boolean } | undefined;
    t = feed((p, at) => {
      found = d.sample(p, at, levels(4)) ?? found;
    }, new Array<number>(49).fill(5), t);
    assert.equal(found, undefined, "not yet");
    feed((p, at) => {
      found = d.sample(p, at, levels(4)) ?? found;
    }, new Array<number>(5).fill(5), t);
    assert.deepEqual(found, { rhythmic: false });
  });

  it("stays quiet without arousal, and for a short squeeze", () => {
    const d = createOrgasmDetector();
    let t = feed((p, at) => d.sample(p, at, levels(0)), new Array<number>(30).fill(1));
    let found: unknown;
    t = feed((p, at) => {
      found = d.sample(p, at, levels(0.5)) ?? found;
    }, new Array<number>(80).fill(5), t);
    assert.equal(found, undefined, "the arousal gate isn't met");
    assert.equal(d.phase(), "idle");
    d.reset();
    t = feed((p, at) => d.sample(p, at, levels(0)), new Array<number>(30).fill(1), t);
    t = feed((p, at) => {
      found = d.sample(p, at, levels(4)) ?? found;
    }, [5, 5, 5, 5, 5, 5, 5, 5, 5, 5], t);
    assert.equal(d.phase(), "sustained");
    feed((p, at) => {
      found = d.sample(p, at, levels(4)) ?? found;
    }, new Array<number>(10).fill(1), t);
    assert.equal(found, undefined);
    assert.equal(d.phase(), "idle");
  });

  it("goes back to idle once the pressure has settled", () => {
    const d = createOrgasmDetector();
    let t = feed((p, at) => d.sample(p, at, levels(0)), new Array<number>(30).fill(1));
    t = feed((p, at) => d.sample(p, at, levels(4)), new Array<number>(60).fill(5), t);
    assert.equal(d.phase(), "detected");
    feed((p, at) => d.sample(p, at, levels(0)), new Array<number>(40).fill(1), t);
    assert.equal(d.phase(), "idle");
  });
});
