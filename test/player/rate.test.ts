// Edging's slowdown on the player: a factor on the user's speed, pausing for
// 0 (and only resuming what it paused), and giving the user's speed back.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createPlaybackRateControl, MIN_RATE } from "../../src/player/rate.ts";

function rig(withPlayer = false) {
  const calls: string[] = [];
  const video = {
    paused: false,
    ended: false,
    seeking: false,
    readyState: 4,
    currentTime: 10,
    playbackRate: 1,
    pause() {
      calls.push("pause");
      this.paused = true;
    },
    play() {
      calls.push("play");
      this.paused = false;
      return Promise.resolve();
    },
  };
  const player = withPlayer
    ? {
        currentTime: () => video.currentTime,
        paused: () => video.paused,
        ended: () => false,
        playbackRate(r?: number) {
          if (r !== undefined) {
            calls.push(`rate ${r}`);
            video.playbackRate = r;
          }
          return video.playbackRate;
        },
        pause: () => video.pause(),
        play: () => video.play(),
      }
    : undefined;
  let present = true;
  const root = { tagName: "VIDEO-JS", querySelector: () => (present ? video : null), player };
  const rc = createPlaybackRateControl({ root: () => root, log: { warn: () => undefined } });
  return { video, calls, rc, gone: () => (present = false), back: () => (present = true) };
}

describe("playback rate control", () => {
  it("plays at the user's speed times the factor and gives the speed back", () => {
    const r = rig();
    r.video.playbackRate = 1.5; // the user's choice
    r.rc.set(1);
    assert.equal(r.video.playbackRate, 1.5, "factor 1 writes nothing");
    r.rc.set(0.5);
    assert.equal(r.video.playbackRate, 0.75);
    r.rc.set(0.4);
    assert.equal(r.video.playbackRate, 0.6000000000000001);
    r.rc.set(null);
    assert.equal(r.video.playbackRate, 1.5);
    assert.equal(r.rc.base(), 1.5);
  });

  it("takes a speed the user picks while slowed as the new base", () => {
    const r = rig();
    r.rc.set(0.5);
    assert.equal(r.video.playbackRate, 0.5);
    r.video.playbackRate = 2; // the speed menu
    r.rc.set(0.5);
    assert.equal(r.rc.base(), 2);
    assert.equal(r.video.playbackRate, 1);
    r.rc.set(1);
    assert.equal(r.video.playbackRate, 2);
  });

  it("goes through video.js when there is a player, and never below the browser's least rate", () => {
    const r = rig(true);
    r.rc.set(0.01);
    assert.deepEqual(r.calls, [`rate ${MIN_RATE}`]);
  });

  it("pauses for 0 and resumes only what it paused", () => {
    const r = rig();
    r.rc.set(0);
    assert.equal(r.video.paused, true);
    r.rc.set(0);
    r.rc.set(0.5);
    assert.equal(r.video.paused, false);
    assert.deepEqual(r.calls, ["pause", "play"]);
    // the user paused: a rising factor doesn't start the video
    r.video.paused = true;
    r.rc.set(0);
    r.rc.set(0.5);
    assert.deepEqual(r.calls, ["pause", "play"]);
  });

  it("lets the user play on through a pause at the edge", () => {
    const r = rig();
    r.rc.set(0);
    r.video.paused = false; // the user pressed play
    r.rc.set(0);
    r.rc.set(0);
    assert.deepEqual(r.calls, ["pause"], "not paused again");
    r.rc.set(0.5);
    r.rc.set(0);
    assert.deepEqual(r.calls, ["pause", "pause"], "the next edge pauses again");
  });

  it("forgets a replaced or missing video", () => {
    const r = rig();
    r.rc.set(0.5);
    r.gone();
    r.rc.set(0.5);
    r.back();
    r.video.playbackRate = 1; // a new element starts at 1
    r.rc.set(1);
    assert.equal(r.video.playbackRate, 1);
  });
});
