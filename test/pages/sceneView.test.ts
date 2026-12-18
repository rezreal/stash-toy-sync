import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { TCODE_PLAYER_NOTICE, tcodePlayerPresent } from "../../src/coexist.ts";
import { ESTIM_TARGETS } from "../../src/mapping/targets.ts";
import {
  channelLabel,
  groupTargets,
  mappingSummary,
  navDot,
  navPanelBox,
  navTitle,
  readPercent,
  sourceText,
  targetLabel,
  targetsFor,
} from "../../src/scene/view.ts";
import { FakeDevice, FakeSelfTimedDevice } from "../fakes/device.ts";

describe("scene tab view", () => {
  it("groups targets in first-seen order", () => {
    const g = groupTargets([
      { id: "L0", label: "Stroke", group: "Linear" },
      { id: "R0", label: "Twist", group: "Rotation" },
      { id: "L1", label: "Surge", group: "Linear" },
      { id: "x", label: "X" },
    ]);
    assert.deepEqual(g.map((x) => [x.label, x.targets.map((t) => t.id)]), [
      ["Linear", ["L0", "L1"]],
      ["Rotation", ["R0"]],
      [undefined, ["x"]],
    ]);
  });

  it("picks a device's targets, or every frame part for DriveFrame devices that name none", () => {
    assert.equal(targetsFor(new FakeDevice("coyote-v3")), ESTIM_TARGETS);
    assert.deepEqual(targetsFor(new FakeSelfTimedDevice("tcode")), []);
    assert.deepEqual(targetsFor(undefined), []);
  });

  it("labels targets, channels and mappings", () => {
    assert.equal(targetLabel("off", ESTIM_TARGETS), "Off");
    assert.equal(targetLabel("a", ESTIM_TARGETS), "Channel A strength");
    assert.equal(targetLabel("L9", ESTIM_TARGETS), "L9 (unknown)");
    assert.equal(channelLabel("stroke"), "stroke (main)");
    assert.equal(mappingSummary({ target: "a", invert: true, min: 10, max: 90 }, ESTIM_TARGETS), "Channel A strength, inverted, 10–90");
    assert.equal(mappingSummary({ target: "off" }, ESTIM_TARGETS), "off");
    assert.match(sourceText("tcode", true), /tcode_map.*Unsaved/);
  });

  it("reads percent fields", () => {
    assert.equal(readPercent("42"), 42);
    assert.equal(readPercent("150"), 100);
    assert.equal(readPercent("-3"), 0);
    assert.equal(readPercent("12,6"), 13);
    assert.equal(readPercent(""), undefined);
    assert.equal(readPercent("x"), undefined);
  });

  it("colours the navbar dot", () => {
    assert.equal(navDot([{ connection: "disconnected" }]), "off");
    assert.equal(navDot([{ connection: "connected", output: { a: 0 } }]), "connected");
    assert.equal(navDot([{ connection: "connected", output: { a: 0, b: 0.4 } }]), "live");
    assert.equal(navTitle("live", 2), "Toy Sync: 2 devices connected, outputting");
  });
});

describe("TCode Player detection", () => {
  it("sees its global or its DOM", () => {
    assert.equal(tcodePlayerPresent({ TCodePlayer: {} }), true);
    assert.equal(tcodePlayerPresent({ document: { querySelector: (s: string) => (s.includes(".tcp-nav") ? {} : null) } }), true);
    assert.equal(tcodePlayerPresent({ document: { querySelector: () => null } }), false);
    assert.match(TCODE_PLAYER_NOTICE, /Settings › Plugins/);
  });
});

describe("navbar panel placement", () => {
  it("stays right-aligned to its button where it fits", () => {
    assert.deepEqual(navPanelBox({ bottom: 50, right: 1200 }, 1280, 800), { top: 54, right: 80, width: 320, maxHeight: 738 });
  });

  it("shifts back on screen on a phone, with icons right of the button", () => {
    // 375 px wide, the button ends at 263 px: right-aligned the panel would start at -57 px
    const box = navPanelBox({ bottom: 54, right: 263 }, 375, 700);
    assert.equal(box.width, 320);
    assert.equal(box.right, 375 - 320 - 8, "its left edge at the margin");
    assert.equal(box.maxHeight, 700 - 58 - 8, "no taller than the room below the button");
  });

  it("narrows to the viewport and keeps a usable height", () => {
    const box = navPanelBox({ bottom: 54, right: 300 }, 300, 100);
    assert.equal(box.width, 284);
    assert.equal(box.right, 8);
    assert.equal(box.maxHeight, 120);
  });
});
