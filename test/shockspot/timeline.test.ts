import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { normalizeSettings } from "../../src/shockspot/motion.ts";
import { scriptSeries, timelineBand } from "../../src/shockspot/timeline.ts";
import { loadShockspotView, VIEW_GLOBAL } from "../../src/shockspot/view3d/loader.ts";

describe("Shockspot preview timeline", () => {
  const s = normalizeSettings({ originMm: 50, depthMm: 100 });
  const points = Array.from({ length: 30 }, (_, i) => ({ at: i * 500, pos: i % 2 }));

  it("plots the script around now as rod positions, running past both edges", () => {
    const series = scriptSeries(points, 5000, s);
    assert.equal(series[0]!.dt, -2500, "one point before the window");
    assert.equal(series[series.length - 1]!.dt, 4500, "one point after it");
    assert.equal(series.find((p) => p.dt === 0)!.mm, 150, "pos 0 = deepest");
    assert.deepEqual(scriptSeries([], 0, s), []);
  });

  it("draws the band from before the entry point to beyond what is asked for", () => {
    assert.deepEqual(timelineBand(s, 50), { topMm: 42, bottomMm: 158 });
    const short = normalizeSettings({ originMm: 150, depthMm: 100 });
    assert.equal(timelineBand(short, 0).bottomMm, 258, "shows the part that doesn't fit");
  });
});

describe("Shockspot 3D view loader", () => {
  it("adds the script once and resolves the view module", async () => {
    const win: Record<string, unknown> = {};
    const added: { src: string; onload: (() => void) | null }[] = [];
    const doc = {
      createElement: () => ({ src: "", async: false, onload: null, onerror: null, remove() {} }),
      head: { appendChild: (el: unknown) => added.push(el as never) },
    };
    const env = { window: win, document: doc, src: "/x.js" };
    const a = loadShockspotView(env);
    const b = loadShockspotView(env);
    assert.equal(added.length, 1);
    win[VIEW_GLOBAL] = { createShockspotView: () => ({}) };
    added[0]!.onload!();
    assert.equal(await a, await b);
  });
});
