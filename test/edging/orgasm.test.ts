// Orgasm detection: a rhythm of contractions, or a clench held for seconds,
// gated by the contraction density.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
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
describe("orgasm detection", () => {
  const levels = (density: number): OrgasmLevels => ({ density, threshold: 4, sustained: 4 / 3, minPeak: 4 / 15 });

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

  it("stays quiet at a low density, and for a short squeeze", () => {
    const d = createOrgasmDetector();
    let t = feed((p, at) => d.sample(p, at, levels(0)), new Array<number>(30).fill(1));
    let found: unknown;
    t = feed((p, at) => {
      found = d.sample(p, at, levels(0.5)) ?? found;
    }, new Array<number>(80).fill(5), t);
    assert.equal(found, undefined, "the density gate isn't met");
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
