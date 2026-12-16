// Toy Sync's panel in the headset: the pure model (hudModel, hudHit,
// paintHud) and its registration with a fake stashXR.hud().
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { DeviceEntry } from "../../src/devices/manager.ts";
import type { DeviceStatus } from "../../src/devices/types.ts";
import type { EdgingStatus } from "../../src/edging/controller.ts";
import { createVrHud, REDRAW_MS } from "../../src/xr/hud.ts";
import {
  EDGING_METER_SPAN,
  HUD_FULL_H,
  HUD_LINE_H,
  HUD_W,
  DEFAULT_HUD_COLORS,
  HUD_WIDTH_M,
  MAX_ROWS,
  hudColors,
  edgingLine,
  fitText,
  hudHit,
  hudModel,
  paintHud,
  type HudState,
  type HudWidget,
} from "../../src/xr/hudView.ts";
import { FakeClock } from "../fakes/clock.ts";
import { FakeCanvasContext, FakeStashXR } from "../fakes/xr.ts";

function entry(instanceId: string, status: DeviceStatus, name = instanceId): DeviceEntry {
  return { instanceId, name, kind: "lovense", id: `${instanceId}-1`, added: true, status };
}

function edging(p: Partial<EdgingStatus> = {}): EdgingStatus {
  return { armed: true, phase: "running", density: 10, threshold: 20, gain: 1, edges: 0, peak: 10, contractions: 3, rate: 1, ...p } as EdgingStatus;
}

const texts = (ws: HudWidget[]) => ws.filter((w) => w.kind === "text").map((w) => (w as { text: string }).text);
const within = (w: HudWidget, width: number, height: number) => w.rect.x >= 0 && w.rect.y >= 0 && w.rect.x + w.rect.w <= width && w.rect.y + w.rect.h <= height;

describe("hudModel", () => {
  it("nothing connected outside a scene with a script: no panel", () => {
    assert.equal(hudModel({ entries: [entry("lovense", { connection: "disconnected" })], gain: 1 }).mode, "none");
    assert.equal(hudModel({ entries: [], gain: 1, scene: { interactive: false, scriptState: "none" } }).mode, "none");
  });

  it("nothing connected in an interactive scene: one line, connect on the page before VR", () => {
    const m = hudModel({ entries: [entry("lovense", { connection: "disconnected" })], gain: 1, scene: { interactive: true, scriptState: "ready" } });
    assert.equal(m.mode, "line");
    assert.equal(m.height, HUD_LINE_H);
    assert.ok(texts(m.widgets).some((t) => t.includes("on the page before entering VR")));
    assert.equal(hudHit(m.widgets, HUD_W / 2, HUD_LINE_H / 2), undefined, "nothing to press");
  });

  it("connected devices: name, battery, meters (A and B), a sensor's reading, and Stop", () => {
    const m = hudModel({
      entries: [
        entry("lovense", { connection: "connected", battery: 80, output: { a: 0.5 } }, "Lush"),
        entry("coyote-v3", { connection: "connected", battery: 15, output: { a: 0.25, b: 0.75 } }, "Coyote"),
        entry("civet", { connection: "connected", sensor: { pressure: 7.9 } }, "Civet"),
        entry("tcode", { connection: "connecting" }, "OSR2"),
      ],
      gain: 1,
      scene: { interactive: true, scriptState: "ready" },
    });
    assert.equal(m.mode, "full");
    assert.equal(m.height, HUD_FULL_H);
    const t = texts(m.widgets);
    for (const want of ["Toy Sync", "Lush", "80 %", "Coyote", "15 %", "Civet", "7.9 kPa", "OSR2: connecting…"]) assert.ok(t.includes(want), `${want} in ${t.join(" | ")}`);
    const meters = m.widgets.filter((w) => w.kind === "meter").map((w) => (w as { value: number }).value);
    assert.deepEqual(meters, [0.5, 0.25, 0.75]);
    const low = m.widgets.find((w) => w.kind === "text" && w.text === "15 %") as { tone: string };
    assert.equal(low.tone, "warn");
    assert.ok(t.some((x) => x.startsWith("Coyote: battery at 15 %")), "low battery warning");
    for (const w of m.widgets) assert.ok(within(w, HUD_W, HUD_FULL_H), `${JSON.stringify(w.rect)} inside the canvas`);
    // nothing overlaps the Stop button, so nothing hides it
    const stop = m.widgets.find((w) => w.kind === "button")!.rect;
    for (const w of m.widgets) {
      if (w.kind === "button") continue;
      const r = w.rect;
      const apart = r.x + r.w <= stop.x || r.x >= stop.x + stop.w || r.y + r.h <= stop.y || r.y >= stop.y + stop.h;
      assert.ok(apart, `${JSON.stringify(r)} clear of Stop`);
    }
  });

  it("more devices than rows: the last row says how many more", () => {
    const entries = Array.from({ length: 6 }, (_, i) => entry(`d${i}`, { connection: "connected", output: { a: 0 } }));
    const t = texts(hudModel({ entries, gain: 1 }).widgets);
    assert.ok(t.includes(`+ ${6 - (MAX_ROWS - 1)} more`));
    assert.ok(!t.includes("d5"));
  });

  it("edging while armed: its phase and the density against the threshold", () => {
    const base: HudState = { entries: [entry("lovense", { connection: "connected", output: { a: 0 } })], gain: 0.5, scene: { interactive: true, scriptState: "ready" } };
    const m = hudModel({ ...base, edging: edging({ density: 15, threshold: 20, rate: 0.6 }) });
    const t = texts(m.widgets);
    assert.ok(t.includes("Edging: 15 of 20 per minute, video at 60 %"));
    assert.ok(t.includes("Toy Sync · gain 50 %"));
    const meter = m.widgets.find((w) => w.kind === "meter" && w.mark !== undefined) as { value: number; mark: number };
    assert.ok(Math.abs(meter.value - 15 / (20 * EDGING_METER_SPAN)) < 1e-9);
    assert.ok(Math.abs(meter.mark - 1 / EDGING_METER_SPAN) < 1e-9);
    // off: no line, no meter
    const off = hudModel({ ...base, edging: edging({ armed: false }) });
    assert.ok(!texts(off.widgets).some((x) => x.startsWith("Edging")));
    assert.ok(!off.widgets.some((w) => w.kind === "meter" && w.mark !== undefined));
  });

  it("edging's phases in words", () => {
    assert.equal(edgingLine(undefined), undefined);
    assert.equal(edgingLine(edging({ armed: false })), undefined);
    assert.deepEqual(edgingLine(edging({ phase: "no-sensor" })), { text: "Edging: no sensor reading, every device is held", tone: "warn" });
    assert.equal(edgingLine(edging({ phase: "cooldown", rate: 0 }))!.text, "Edging: at the edge, holding, video paused");
    assert.equal(edgingLine(edging({ phase: "resuming", gain: 0.4 }))!.text, "Edging: coming back, output at 40 %");
  });

  it("device messages: calibrate first, errors, no funscript; as many as fit", () => {
    const m = hudModel({
      entries: [
        entry("coyote-v3", { connection: "connected", needsCalibration: true, output: { a: 0, b: 0 } }, "Coyote"),
        entry("lovense", { connection: "error", message: "Bluetooth is off" }, "Lush"),
      ],
      gain: 1,
      edging: edging({ phase: "no-sensor" }),
      scene: { interactive: true, scriptState: "missing" },
    });
    const t = texts(m.widgets);
    assert.ok(t.includes("Coyote: calibrate it on the page first"));
    assert.ok(t.includes("Lush: Bluetooth is off"));
    assert.ok(t.includes("Edging: no sensor reading, every device is held"));
    for (const w of m.widgets) assert.ok(within(w, HUD_W, HUD_FULL_H), `${JSON.stringify(w.rect)} inside the canvas`);
  });

  it("a device that failed is enough for a panel (to say why)", () => {
    const m = hudModel({ entries: [entry("lovense", { connection: "error", message: "Device not found" }, "Lush")], gain: 1 });
    assert.equal(m.mode, "full");
    assert.ok(texts(m.widgets).includes("Lush: Device not found"));
  });

  it("while a VR scene's details load, says the funscript is loading (not that there is none)", () => {
    const m = hudModel({ entries: [entry("lovense", { connection: "connected", output: { a: 0 } })], gain: 1, scene: { interactive: false, scriptState: "loading" } });
    assert.ok(texts(m.widgets).includes("Loading the funscript…"));
  });
});

describe("hudHit", () => {
  const m = hudModel({ entries: [entry("lovense", { connection: "connected", output: { a: 0 } })], gain: 1 });
  const stop = m.widgets.find((w) => w.kind === "button")!;

  it("Stop is large and hit anywhere on it", () => {
    assert.ok(stop.rect.w >= 200 && stop.rect.h >= 200);
    assert.equal(hudHit(m.widgets, stop.rect.x + 1, stop.rect.y + 1), "stop");
    assert.equal(hudHit(m.widgets, stop.rect.x + stop.rect.w / 2, stop.rect.y + stop.rect.h / 2), "stop");
    assert.equal(hudHit(m.widgets, stop.rect.x + stop.rect.w - 1, stop.rect.y + stop.rect.h - 1), "stop");
  });

  it("nothing else is pressed", () => {
    assert.equal(hudHit(m.widgets, stop.rect.x - 1, stop.rect.y + 10), undefined);
    assert.equal(hudHit(m.widgets, 50, 100), undefined, "a device row");
    assert.equal(hudHit(m.widgets, stop.rect.x + 10, stop.rect.y + stop.rect.h + 1), undefined);
  });
});

describe("paintHud", () => {
  it("paints every text, the meters and the Stop button from the model", () => {
    const m = hudModel({ entries: [entry("lovense", { connection: "connected", battery: 50, output: { a: 0.5 } }, "Lush")], gain: 1, edging: edging() });
    const ctx = new FakeCanvasContext();
    paintHud(ctx, m);
    assert.equal(ctx.clears, 1);
    for (const want of ["Toy Sync", "Lush", "50 %", "Stop", "Edging: 10 of 20 per minute"]) assert.ok(ctx.texts.includes(want), want);
    assert.ok(ctx.rects > 5);
  });

  it("an empty model only clears", () => {
    const ctx = new FakeCanvasContext();
    paintHud(ctx, hudModel({ entries: [], gain: 1 }));
    assert.equal(ctx.clears, 1);
    assert.equal(ctx.rects, 0);
  });

  it("cuts text that doesn't fit", () => {
    const ctx = new FakeCanvasContext();
    ctx.font = "20px sans";
    assert.equal(fitText(ctx, "short", 100), "short");
    const cut = fitText(ctx, "a much longer line of text", 100);
    assert.ok(cut.endsWith("…"));
    assert.ok(ctx.measureText(cut).width <= 100);
  });
});

describe("the VR panel's registration", () => {
  function setup(state: HudState) {
    const t = new FakeClock();
    const xr = new FakeStashXR();
    const contexts: FakeCanvasContext[] = [];
    let current = state;
    let stops = 0;
    const hud = createVrHud({
      state: () => current,
      stop: () => {
        stops++;
        current = { ...current, entries: [] };
      },
      makeCanvas: (w, h) => {
        const ctx = new FakeCanvasContext();
        contexts.push(ctx);
        return { canvas: { width: w, height: h } as HTMLCanvasElement, ctx };
      },
      timers: t,
    });
    return { t, xr, hud, contexts, set: (s: HudState) => (current = s), stops: () => stops };
  }
  const connected: HudState = { entries: [entry("lovense", { connection: "connected", output: { a: 0.1 } }, "Lush")], gain: 1, scene: { interactive: true, scriptState: "ready" } };

  it("adds the panel while a session runs, redraws when it changes, removes it when the session ends", () => {
    const s = setup(connected);
    s.hud.session(s.xr);
    assert.equal(s.xr.liveHuds.length, 1);
    const h = s.xr.liveHuds[0]!;
    assert.equal(h.opts?.widthM, HUD_WIDTH_M);
    assert.equal(h.canvas.width, HUD_W);
    assert.equal(h.canvas.height, HUD_FULL_H);
    assert.equal(h.updates, 1);
    s.t.advance(REDRAW_MS * 3);
    assert.equal(h.updates, 1, "unchanged: not uploaded again");
    s.set({ ...connected, entries: [entry("lovense", { connection: "connected", output: { a: 0.9 } }, "Lush")] });
    s.t.advance(REDRAW_MS);
    assert.equal(h.updates, 2);
    s.hud.session(null);
    assert.equal(h.removed, true);
    assert.equal(s.t.pending, 0, "no redraws outside a session");
  });

  it("Stop on the panel stops everything; then the one line shows instead", () => {
    const s = setup(connected);
    s.hud.session(s.xr);
    const h = s.xr.liveHuds[0]!;
    h.select(HUD_W - 100, 100);
    assert.equal(s.stops(), 1);
    assert.equal(h.removed, true, "the full panel goes");
    const line = s.xr.liveHuds[0]!;
    assert.equal(line.canvas.height, HUD_LINE_H);
    line.select(HUD_W - 100, 50);
    assert.equal(s.stops(), 1, "the line has no button");
  });

  it("a select off the button does nothing", () => {
    const s = setup(connected);
    s.hud.session(s.xr);
    s.xr.liveHuds[0]!.select(10, 10);
    assert.equal(s.stops(), 0);
  });

  it("no panel without hud() in the contract, or with nothing to show", () => {
    const s = setup(connected);
    s.hud.session({ version: 1 });
    assert.equal(s.t.pending, 0);
    const quiet = setup({ entries: [], gain: 1 });
    quiet.hud.session(quiet.xr);
    assert.equal(quiet.xr.huds.length, 0);
    quiet.set(connected);
    quiet.t.advance(REDRAW_MS);
    assert.equal(quiet.xr.liveHuds.length, 1, "appears once a device connects");
  });

  it("a hud() that throws doesn't break anything", () => {
    const s = setup(connected);
    const api = { hud: () => { throw new Error("boom"); } };
    const warn = console.warn;
    console.warn = () => undefined;
    try {
      s.hud.session(api);
      s.t.advance(REDRAW_MS);
    } finally {
      console.warn = warn;
    }
    s.hud.session(null);
    assert.equal(s.t.pending, 0);
  });
});

describe("the panel's colors", () => {
  // stash-webxr's palette() for stash's dark default theme
  const dark = { source: "theme", dark: true, surface: "#30404d", surfaceAlt: "#394b59", edge: "#3c7fa6", text: "#f5f8fa", muted: "#bfccd6", primary: "#137cbd", onPrimary: "#ffffff", accent: "#48aff0", error: "#ff7a7a" };

  it("take the console's colors from stash-webxr's palette", () => {
    const c = hudColors(dark);
    assert.equal(c.card, "#30404d");
    assert.equal(c.edge, "#3c7fa6");
    assert.equal(c.text.normal, "#f5f8fa");
    assert.equal(c.text.error, "#ff7a7a");
    assert.equal(c.meter.normal, "#48aff0");
    assert.equal(c.text.warn, DEFAULT_HUD_COLORS.text.warn);
  });

  it("keep Toy Sync's own without a palette, or with an incomplete or odd one", () => {
    assert.equal(hudColors(null), DEFAULT_HUD_COLORS);
    assert.equal(hudColors(undefined), DEFAULT_HUD_COLORS);
    assert.equal(hudColors({ ...dark, accent: undefined }), DEFAULT_HUD_COLORS);
    assert.equal(hudColors({ ...dark, text: "red" }), DEFAULT_HUD_COLORS);
  });

  it("darken the warning amber on a light console", () => {
    const c = hudColors({ ...dark, dark: false, surface: "#f2f5f7", text: "#1b2630" });
    assert.notEqual(c.text.warn, DEFAULT_HUD_COLORS.text.warn);
  });

  it("are what the panel is painted with; Stop stays red", () => {
    const m = hudModel({ entries: [entry("lovense", { connection: "connected", battery: 50, output: { a: 0.5 } }, "Lush")], gain: 1 });
    const ctx = new FakeCanvasContext();
    paintHud(ctx, m, hudColors(dark));
    assert.ok(ctx.fills.includes("rgba(48, 64, 77, 0.9)"), "the card");
    assert.ok(ctx.fills.includes("#f5f8fa"), "text");
    assert.ok(ctx.fills.includes("#48aff0"), "a meter");
    assert.ok(ctx.fills.includes("#d62839"), "Stop");
  });

  it("are read from the session's contract when the panel is added", () => {
    const xr = new FakeStashXR();
    xr.palette = () => dark;
    const contexts: FakeCanvasContext[] = [];
    const hud = createVrHud({
      state: () => ({ entries: [entry("lovense", { connection: "connected", output: { a: 0.1 } }, "Lush")], gain: 1, scene: { interactive: true, scriptState: "ready" } }),
      stop() {},
      makeCanvas: (w, h) => {
        const ctx = new FakeCanvasContext();
        contexts.push(ctx);
        return { canvas: { width: w, height: h } as HTMLCanvasElement, ctx };
      },
      timers: new FakeClock(),
    });
    hud.session(xr);
    assert.ok(contexts[0]!.fills.includes("rgba(48, 64, 77, 0.9)"));
    hud.dispose();

    const broken = new FakeStashXR();
    broken.palette = () => {
      throw new Error("boom");
    };
    const before = contexts.length;
    hud.session(broken);
    const ctx = contexts[before] ?? contexts[0]!;
    assert.ok(ctx.fills.includes("rgba(14, 20, 26, 0.9)"), "Toy Sync's own card");
    hud.dispose();
  });
});
