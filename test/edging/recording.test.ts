// Recording a session: what goes in, times relative to the start, the limit,
// and the file name.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRecorder, durationText, RECORDING_FORMAT, recordingFileName, type RecordingSettings } from "../../src/edging/recording.ts";

const SETTINGS: RecordingSettings = { density: 20, windowSec: 15, cooldownSec: 3, rampSec: 30, nudgePercent: 80, slowest: 0.5 };

describe("recording a session", () => {
  it("records nothing until started", () => {
    const r = createRecorder();
    r.reading(3, 100, 5);
    r.mark(100);
    assert.equal(r.active(), false);
    assert.equal(r.stop(200), undefined);
    assert.deepEqual(r.summary(200), { active: false, ms: 0, readings: 0, contractions: 0, marks: 0, truncated: false });
  });

  it("keeps readings, contractions, marks and events in ms since the start", () => {
    const r = createRecorder();
    r.start(10_000, new Date("2026-12-11T00:30:00Z"), SETTINGS);
    r.reading(1.234, 10_000, 0);
    r.reading(3.456, 10_100, 12.34);
    r.contraction(10_100, 2.222);
    r.mark(10_150);
    r.event("edge", 10_200, { density: 21, edges: 1 });
    assert.deepEqual(r.summary(12_000), { active: true, ms: 2000, readings: 2, contractions: 1, marks: 1, truncated: false });
    const f = r.stop(12_500)!;
    assert.equal(r.active(), false);
    assert.equal(f.format, RECORDING_FORMAT);
    assert.equal(f.version, 1);
    assert.equal(f.started, "2026-12-11T00:30:00.000Z");
    assert.equal(f.durationMs, 2500);
    assert.deepEqual(f.settings, SETTINGS);
    assert.deepEqual(f.columns, ["ms", "kPa", "perMinute"]);
    assert.deepEqual(f.readings, [
      [0, 1.23, 0],
      [100, 3.46, 12.3],
    ]);
    assert.deepEqual(f.contractions, [[100, 2.22]]);
    assert.deepEqual(f.marks, [150]);
    assert.deepEqual(f.events, [{ density: 21, edges: 1, ms: 200, kind: "edge" }]);
    assert.doesNotThrow(() => JSON.parse(JSON.stringify(f)));
  });

  it("starts over on a new start", () => {
    const r = createRecorder();
    r.start(0, new Date(), SETTINGS);
    r.reading(1, 0, 0);
    r.start(5000, new Date(), SETTINGS);
    r.reading(2, 5100, 0);
    assert.deepEqual(r.stop(6000)!.readings, [[100, 2, 0]]);
  });

  it("stops by itself at the limit, keeping what it has", () => {
    const r = createRecorder(1000);
    r.start(0, new Date(), SETTINGS);
    r.reading(1, 500, 0);
    r.reading(1, 1500, 0);
    r.mark(1600);
    assert.equal(r.summary(2000).truncated, true);
    assert.equal(r.summary(2000).ms, 1000);
    const f = r.stop(9000)!;
    assert.equal(f.truncated, true);
    assert.equal(f.durationMs, 1000);
    assert.equal(f.readings.length, 1);
    assert.equal(f.marks.length, 0);
  });

  it("names the file after its start, and says a duration as m:ss", () => {
    assert.equal(recordingFileName(new Date(2026, 11, 1, 9, 5)), "toysync-edging-2026-12-01-0905.json");
    assert.equal(durationText(0), "0:00");
    assert.equal(durationText(65_400), "1:05");
    assert.equal(durationText(3_600_000), "60:00");
  });
});
