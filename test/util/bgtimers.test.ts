import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createBackgroundTimers, deviceTimers, type TimerWorkerLike } from "../../src/util/bgtimers.ts";
import { GLOBAL_TIMERS } from "../../src/util/timers.ts";
import { FakeClock } from "../fakes/clock.ts";

/** a worker whose timers the test fires by hand (as if the page's were held back) */
class FakeWorker implements TimerWorkerLike {
  static last: FakeWorker | undefined;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  asked: [number, number][] = [];
  terminated = false;
  constructor() {
    FakeWorker.last = this;
  }
  postMessage(msg: unknown): void {
    this.asked.push(msg as [number, number]);
  }
  terminate(): void {
    this.terminated = true;
  }
  fire(id: number): void {
    this.onmessage?.({ data: id });
  }
}

const opts = { worker: FakeWorker, createObjectURL: () => "blob:x" };

describe("background timers", () => {
  it("runs a callback once, from the worker when the page's timer is held back", () => {
    const clock = new FakeClock();
    const t = createBackgroundTimers(clock, opts);
    const w = FakeWorker.last!;
    let n = 0;
    t.setTimeout(() => n++, 20);
    assert.deepEqual(w.asked, [[1, 20]]);
    w.fire(1);
    assert.equal(n, 1);
    clock.advance(1000);
    assert.equal(n, 1, "the page's timer was dropped");
  });

  it("runs from the page's timer when the worker is late or broken", () => {
    const clock = new FakeClock();
    const t = createBackgroundTimers(clock, opts);
    const w = FakeWorker.last!;
    let n = 0;
    t.setTimeout(() => n++, 20);
    clock.advance(20);
    assert.equal(n, 1);
    w.fire(1);
    assert.equal(n, 1, "the worker's late tick is dropped");
    w.onerror?.(new Error("csp"));
    t.setTimeout(() => n++, 5);
    assert.equal(w.asked.length, 1, "a broken worker isn't asked again");
    clock.advance(5);
    assert.equal(n, 2);
  });

  it("clears both, and disposing stops the worker", () => {
    const clock = new FakeClock();
    const t = createBackgroundTimers(clock, opts);
    const w = FakeWorker.last!;
    let n = 0;
    const h = t.setTimeout(() => n++, 20);
    t.clearTimeout(h);
    w.fire(1);
    clock.advance(50);
    assert.equal(n, 0);
    t.dispose();
    assert.equal(w.terminated, true);
  });

  it("falls back to the plain timers without Worker", () => {
    const clock = new FakeClock();
    const t = createBackgroundTimers(clock, { worker: null });
    let n = 0;
    t.setTimeout(() => n++, 10);
    clock.advance(10);
    assert.equal(n, 1);
  });

  it("leaves a test's fake clock alone", () => {
    const clock = new FakeClock();
    assert.equal(deviceTimers(clock), clock);
    // Node has no global Worker: the page's timers pass through unchanged in behaviour
    assert.equal(typeof deviceTimers(GLOBAL_TIMERS).setTimeout, "function");
  });
});
