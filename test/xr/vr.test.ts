// VR playback through stash-webxr end to end: the real engine, manager,
// binder, scene map store, scene tracker, clock and rate control behind the
// playback host, fed by the stashXR follower and the external binding; fake
// devices, a fake stashXR and fake <video> elements.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createDeviceManager } from "../../src/devices/manager.ts";
import { createDriverRegistry, type DriverBaseContext } from "../../src/devices/registry.ts";
import type { DeviceProgram } from "../../src/devices/types.ts";
import { edgingInScene } from "../../src/edging/scene.ts";
import { parseFunscript, type Funscript } from "../../src/funscript/parse.ts";
import { createSceneBinder } from "../../src/mapping/binder.ts";
import { createSceneMapStore } from "../../src/mapping/store.ts";
import { createVideoClock } from "../../src/player/clock.ts";
import { createPlaybackHost, TICK_MS, type PlaybackHost } from "../../src/player/host.ts";
import { createPlaybackRateControl } from "../../src/player/rate.ts";
import type { StashScene } from "../../src/player/ToySyncSlot.tsx";
import { createSyncEngine, STOP_HOLD_MS } from "../../src/sync/engine.ts";
import { createSceneTracker } from "../../src/sync/scene.ts";
import { createSettingsStore, DEFAULT_SETTINGS } from "../../src/sync/settings.ts";
import { createExternalBinding, elementSource } from "../../src/xr/external.ts";
import { CHECK_MS, followStashXR, libraryPlayback } from "../../src/xr/follow.ts";
import { FakeClock, flush } from "../fakes/clock.ts";
import { FakeDevice, FakeSelfTimedDevice } from "../fakes/device.ts";
import { FakeMediaElement, FakeStashXR, FakeXRWindow } from "../fakes/xr.ts";

const a = (at: number, pos: number) => ({ at, pos });
/** the stroke held deep: intensity 1 in position mode */
const deep = (): Funscript => parseFunscript({ actions: [a(0, 0), a(600_000, 0)] });

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const scene7: StashScene = {
  id: "7",
  title: "Seven",
  interactive: true,
  custom_fields: { toysync_map: JSON.stringify({ v: 1, offsetMs: 120, devices: {} }) },
  files: [{ id: "f7", fingerprints: [{ type: "oshash", value: "abc" }] }],
  tags: [{ name: "Edging", aliases: ["edge"] }],
};

function setup(opts: { scenes?: Record<string, StashScene | Promise<StashScene | undefined>>; scripts?: Record<string, Funscript | undefined> } = {}) {
  const t = new FakeClock();
  const settings = createSettingsStore({ ...DEFAULT_SETTINGS, mode: "position" });
  const context: DriverBaseContext = { settings: () => settings.get(), onSettings: (cb) => settings.onChange(cb), timers: t, now: t.now };
  const registry = createDriverRegistry();
  registry.register("lovense", () => new FakeDevice("lovense"));
  registry.register("tcode", () => Object.assign(new FakeSelfTimedDevice("tcode"), { defaultMapping: () => ({ stroke: { target: "L0" } }) }));
  const manager = createDeviceManager({ context, registry, timers: t });
  const engine = createSyncEngine({ output: { drive: (f, k) => manager.driveAll(f, k) }, now: t.now, timers: t });
  engine.setSettings(settings.get());
  const store = createSceneMapStore({ saveField: async () => undefined });
  const tracker = createSceneTracker();
  let host: PlaybackHost | undefined;
  const clock = createVideoClock({ root: () => host?.root() ?? null, getters: () => host?.getters() ?? [] });
  const binder = createSceneBinder({ manager, engine, store, settings, clock, gain: () => 1 });
  host = createPlaybackHost({ sceneMaps: store, binder, scene: tracker, engine, clock, timers: t });
  const rate = createPlaybackRateControl({ root: () => host!.root(), getters: () => host!.getters(), log: { warn: () => undefined } });
  const scenes: Record<string, StashScene | Promise<StashScene | undefined>> = { "7": scene7, ...opts.scenes };
  const scripts: Record<string, Funscript | undefined> = { "7": deep(), "8": deep(), ...opts.scripts };
  const calls = { scene: [] as string[], script: [] as string[], settings: 0, resume: 0 };
  const warnings: unknown[] = [];
  const external = createExternalBinding({
    host,
    loadScene: async (id) => {
      calls.scene.push(id);
      const s = scenes[id];
      if (s === undefined) throw new Error("no such scene");
      return s;
    },
    loadScript: async (id) => {
      calls.script.push(id);
      return scripts[id];
    },
    loadSettings: async () => {
      calls.settings++;
    },
    resumeAll: () => calls.resume++,
    log: { warn: (...w: unknown[]) => warnings.push(w) },
  });
  const win = new FakeXRWindow();
  const xr = new FakeStashXR();
  const sessions: unknown[] = [];
  const stop = followStashXR(win, { playback: (p) => external.follow(p), session: (s) => sessions.push(s) }, { timers: t });
  const lovense = manager.device("lovense") as FakeDevice;
  const tcode = manager.device("tcode") as FakeSelfTimedDevice;
  const lastFrame = () => lovense.frames.at(-1);
  return { t, settings, manager, engine, store, tracker, clock, binder, host, rate, external, win, xr, sessions, stop, lovense, tcode, lastFrame, calls, warnings };
}

type Setup = ReturnType<typeof setup>;

/** stash-webxr starts a session and its in-VR player plays scene `id` on `video` */
async function playInVr(s: Setup, video: FakeMediaElement, id = "7"): Promise<void> {
  if (!s.win.stashXR) s.win.install(s.xr);
  if (!s.xr.session) s.xr.setSession({ id: "session" });
  s.xr.setPlayback({ sceneId: id, video: video.asVideo(), source: "library" });
  await flush();
}

function start(video: FakeMediaElement, at = 10): void {
  video.currentTime = at;
  video.paused = false;
  video.emit("playing");
}

describe("VR library playback (external binding)", () => {
  it("without stash-webxr nothing is followed: one ready listener, no timers, no binding", () => {
    const s = setup();
    assert.equal(s.win.listenerCount, 1);
    assert.equal(s.t.pending, 0);
    assert.equal(s.host.active(), undefined);
    s.stop();
    assert.equal(s.win.listenerCount, 0);
  });

  it("a contract without onPlayback / onSession is left alone", () => {
    const s = setup();
    s.win.install({ version: 1, screen: () => null });
    assert.equal(s.host.active(), undefined);
    assert.deepEqual(s.sessions, []);
  });

  it("binds the scene like the scene page: details, stored mapping, tags, script, settings, reconnect", async () => {
    const s = setup();
    const video = new FakeMediaElement();
    await playInVr(s, video);
    assert.equal(s.host.active(), "external");
    assert.deepEqual(s.calls.scene, ["7"]);
    assert.deepEqual(s.calls.script, ["7"]);
    assert.equal(s.calls.settings, 1);
    assert.equal(s.calls.resume, 1);
    const open = s.tracker.open()!;
    assert.equal(open.id, "7");
    assert.equal(open.title, "Seven");
    assert.equal(open.interactive, true);
    assert.equal(open.scriptState, "ready");
    assert.deepEqual(open.tags, ["Edging", "edge"]);
    assert.ok(edgingInScene({ open: true, tags: open.tags, tag: "edging" }).active, "the edging tag counts like on the scene page");
    assert.equal(s.store.state()!.sceneId, "7");
    assert.equal(s.clock.offsetMs(), 120, "toysync_map's offset applies");
    assert.equal(s.binder.sceneId(), "7");
  });

  it("outputs only while the element plays; 0 on pause, seek, buffering and the end", async () => {
    const s = setup();
    const video = new FakeMediaElement();
    await playInVr(s, video);
    s.t.advance(TICK_MS);
    assert.equal(s.lastFrame(), null, "paused: silence");
    start(video);
    assert.equal(s.lastFrame()!.intensity, 1, "playing: the media event ticks at once");
    s.t.advance(TICK_MS * 3);
    assert.equal(s.lastFrame()!.intensity, 1, "and the host ticks on");

    video.pause();
    assert.equal(s.lastFrame(), null, "pause");
    start(video, 20);
    // the 0 is held a little, so a quick resume can't swallow it
    s.t.advance(STOP_HOLD_MS + TICK_MS);
    assert.equal(s.lastFrame()!.intensity, 1);
    video.seeking = true;
    video.emit("seeking");
    assert.equal(s.lastFrame(), null, "seek");
    video.seeking = false;
    video.emit("seeked");
    video.readyState = 2;
    video.emit("waiting");
    assert.equal(s.lastFrame(), null, "buffering");
    video.readyState = 4;
    video.emit("playing");
    s.t.advance(STOP_HOLD_MS + TICK_MS);
    assert.equal(s.lastFrame()!.intensity, 1);
    video.ended = true;
    video.emit("ended");
    assert.equal(s.lastFrame(), null, "ended");
  });

  it("self-timed devices get the element's clock; edging's slowdown and pause go to the element", async () => {
    const s = setup();
    const video = new FakeMediaElement();
    await playInVr(s, video);
    start(video, 30);
    const program = s.tcode.programs.at(-1) as DeviceProgram;
    assert.ok(program);
    assert.equal(program.sceneId, "7");
    assert.equal(program.clock.scriptMs(), 30_000 + 120);
    assert.equal(program.clock.playing(), true);

    s.rate.set(0.5);
    assert.equal(video.playbackRate, 0.5);
    assert.equal(s.clock.rate(), 0.5);
    s.rate.set(0);
    assert.deepEqual(video.calls, ["pause"], "factor 0 pauses the element");
    assert.equal(s.lastFrame(), null);
    s.rate.set(1);
    assert.deepEqual(video.calls, ["pause", "play"], "and plays it on when the factor rises");
    assert.equal(video.playbackRate, 1);
  });

  it("wins over the scene page while it plays; the page takes over again when it ends", async () => {
    const s = setup();
    const page = new FakeMediaElement();
    s.host.set("page", { source: elementSource(page.asVideo()), scene: { sceneId: "3", interactive: true, scriptState: "ready", script: deep() } });
    start(page);
    assert.equal(s.tracker.open()!.id, "3");
    assert.equal(s.lastFrame()!.intensity, 1);

    const vr = new FakeMediaElement();
    await playInVr(s, vr);
    assert.equal(s.host.active(), "external");
    assert.equal(s.tracker.open()!.id, "7");
    assert.equal(s.lastFrame(), null, "the VR video is paused: the page's playing video no longer drives anything");
    s.t.advance(TICK_MS * 2);
    assert.equal(s.lastFrame(), null);
    page.emit("playing");
    assert.equal(s.lastFrame(), null, "the page's media events don't reach the engine");

    // the page's slot updates its scene meanwhile: nothing changes until VR is done
    s.host.set("page", { source: elementSource(page.asVideo()), scene: { sceneId: "4", interactive: true, scriptState: "ready", script: deep() } });
    assert.equal(s.tracker.open()!.id, "7");
    start(vr);
    s.t.advance(STOP_HOLD_MS + TICK_MS);
    assert.equal(s.lastFrame()!.intensity, 1);

    // back to the library: the page binding again
    s.xr.setPlayback(null);
    await flush();
    assert.equal(s.host.active(), "page");
    assert.equal(s.tracker.open()!.id, "4");
    s.t.advance(STOP_HOLD_MS + TICK_MS);
    assert.equal(s.lastFrame()!.intensity, 1, "the page's video plays");
    vr.pause();
    assert.equal(s.lastFrame()!.intensity, 1, "the VR element's events are no longer listened to");
    assert.equal(vr.listenerCount, 0);
  });

  it("ignores focus mode's page playback (the page binding covers it)", async () => {
    const s = setup();
    const page = new FakeMediaElement();
    s.win.install(s.xr);
    s.xr.setSession({ id: "session" });
    s.xr.setPlayback({ sceneId: "7", video: page.asVideo(), source: "page" });
    await flush();
    assert.equal(s.host.active(), undefined);
    assert.deepEqual(s.calls.scene, []);
    assert.equal(libraryPlayback({ sceneId: "", video: page.asVideo(), source: "library" }), null);
    assert.equal(libraryPlayback(null), null);
  });

  it("the session ending stops everything", async () => {
    const s = setup();
    const video = new FakeMediaElement();
    await playInVr(s, video);
    start(video);
    assert.equal(s.lastFrame()!.intensity, 1);
    s.xr.setSession(null);
    assert.equal(s.host.active(), undefined);
    assert.equal(s.lastFrame(), null);
    assert.equal(s.tracker.open(), undefined);
    assert.equal(s.tcode.programs.at(-1), null, "self-timed devices lose their program");
    s.t.advance(TICK_MS * 4);
    assert.equal(s.lastFrame(), null, "nothing ticks any more");
  });

  it("the contract disappearing stops everything; a new one is followed", async () => {
    const s = setup();
    const video = new FakeMediaElement();
    await playInVr(s, video);
    start(video);
    s.win.stashXR = undefined;
    s.t.advance(CHECK_MS);
    assert.equal(s.host.active(), undefined);
    assert.equal(s.lastFrame(), null);
    assert.equal(s.xr.subscribers, 0, "unsubscribed from the old contract");
    assert.equal(s.sessions.at(-1), null);

    const again = new FakeStashXR();
    s.win.install(again);
    again.setSession({ id: "s2" });
    again.setPlayback({ sceneId: "7", video: video.asVideo(), source: "library" });
    await flush();
    assert.equal(s.host.active(), "external");
  });

  it("an element swapped under the same scene: the engine stops and self-timed devices resync", async () => {
    const s = setup();
    const v1 = new FakeMediaElement();
    await playInVr(s, v1);
    start(v1);
    const events: string[] = [];
    s.clock.onChange((e) => events.push(e));
    const v2 = new FakeMediaElement();
    s.xr.setPlayback({ sceneId: "7", video: v2.asVideo(), source: "library" });
    await flush();
    assert.equal(s.lastFrame(), null, "v2 is paused");
    assert.ok(events.includes("seek"));
    assert.equal(v1.listenerCount, 0);
  });

  it("an answer for an older scene is dropped", async () => {
    const slow = deferred<StashScene | undefined>();
    const s = setup({ scenes: { "6": slow.promise, "8": { id: "8", title: "Eight", interactive: true } } });
    const video = new FakeMediaElement();
    await playInVr(s, video, "6");
    await playInVr(s, video, "8");
    slow.resolve({ id: "6", title: "Six", interactive: true });
    await flush();
    assert.equal(s.tracker.open()!.id, "8");
    assert.equal(s.tracker.open()!.title, "Eight");
    assert.deepEqual(s.calls.script, ["8"]);
  });

  it("without the scene's details the devices stay off", async () => {
    const s = setup();
    const video = new FakeMediaElement();
    await playInVr(s, video, "404");
    start(video);
    assert.equal(s.host.active(), "external");
    assert.equal(s.lastFrame(), null);
    assert.equal(s.host.scene()!.scriptState, "error");
    assert.equal(s.warnings.length, 1);
  });

  it("a scene that isn't interactive gets no script and no reconnect", async () => {
    const s = setup({ scenes: { "9": { id: "9", interactive: false, tags: [] } } });
    const video = new FakeMediaElement();
    await playInVr(s, video, "9");
    start(video);
    assert.deepEqual(s.calls.script, []);
    assert.equal(s.calls.resume, 0);
    assert.equal(s.tracker.open()!.scriptState, "none");
    assert.equal(s.lastFrame(), null);
  });

  it("a scene without a usable funscript is marked missing", async () => {
    const s = setup({ scenes: { "8": { id: "8", interactive: true } }, scripts: { "8": undefined } });
    await playInVr(s, new FakeMediaElement(), "8");
    assert.equal(s.tracker.open()!.scriptState, "missing");
  });
});

describe("playback host", () => {
  function recorder() {
    const log: string[] = [];
    const t = new FakeClock();
    const host = createPlaybackHost({
      sceneMaps: { bind: (id) => log.push(`bind ${id}`), unbind: (id) => log.push(`unbind ${id}`) },
      binder: { setScene: (sc) => log.push(`binder ${sc ? `${sc.sceneId}${sc.script ? "+script" : ""}` : "none"}`) },
      scene: { set: (info) => log.push(`scene ${info ? info.id : "none"}`) },
      engine: { tick: (p) => (log.push(`tick ${p.playing}`), null), stop: () => log.push("stop"), mapping: () => undefined },
      clock: { notify: (e) => log.push(`notify ${e}`) },
      timers: t,
    });
    return { log, t, host };
  }
  const source = (v = new FakeMediaElement()) => elementSource(v.asVideo());

  it("binds the stored mapping once per scene and fields, the script when it arrives", () => {
    const { log, host } = recorder();
    const src = source();
    host.set("page", { source: src, scene: { sceneId: "1", interactive: true, scriptState: "loading", fields: { a: 1 } } });
    host.set("page", { source: src, scene: { sceneId: "1", interactive: true, scriptState: "loading", fields: { a: 1 } } });
    host.set("page", { source: src, scene: { sceneId: "1", interactive: true, scriptState: "ready", script: deep(), fields: { a: 1 } } });
    assert.deepEqual(
      log.filter((l) => !l.startsWith("tick") && !l.startsWith("scene")),
      ["bind 1", "binder 1", "binder 1+script"],
    );
  });

  it("a binding going away stops the engine first, then unbinds; nothing ticks after", () => {
    const { log, t, host } = recorder();
    host.set("page", { source: source(), scene: { sceneId: "1", interactive: true, scriptState: "none" } });
    log.length = 0;
    host.set("page", undefined);
    assert.deepEqual(log, ["stop", "unbind 1", "binder none", "scene none"]);
    assert.equal(t.pending, 0);
  });

  it("the page path without an external binding sends no extra seek", () => {
    const { log, host } = recorder();
    host.set("page", { source: source(), scene: { sceneId: "1", interactive: true, scriptState: "none" } });
    assert.ok(!log.includes("notify seek"));
  });
});
