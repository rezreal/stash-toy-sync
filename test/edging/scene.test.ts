// Edging only in edging scenes: the edging tag (name or alias, case ignored),
// unless the scene's own mapping switches it on or off.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { edgingChoice, edgingInScene, edgingSceneText, hasTag, tagNames, withEnabled, withSlowest } from "../../src/edging/scene.ts";
import { parseSceneMap, serializeSceneMap } from "../../src/mapping/sceneMap.ts";

describe("the edging tag", () => {
  it("reads a scene's tag names and aliases", () => {
    assert.deepEqual(tagNames([{ name: "Edging", aliases: ["denial", " ", null] }, null, { name: "Solo" }, { name: "edging " }]), ["Edging", "denial", "Solo", "edging"]);
    assert.deepEqual(tagNames(undefined), []);
  });

  it("matches by name or alias, case ignored, never for an empty tag", () => {
    assert.equal(hasTag(["Edging"], "edging"), true);
    assert.equal(hasTag(["denial"], " Denial "), true);
    assert.equal(hasTag(["edging-hard"], "edging"), false, "a whole name, not a part");
    assert.equal(hasTag(["edging"], ""), false);
    assert.equal(hasTag(undefined, "edging"), false);
  });

  it("decides: the scene's own switch first, then the tag; nothing without a scene", () => {
    assert.deepEqual(edgingInScene({ open: false, tags: ["edging"], tag: "edging" }), { active: false, reason: "no-scene" });
    assert.deepEqual(edgingInScene({ open: true, tags: ["edging"], tag: "edging" }), { active: true, reason: "tag" });
    assert.deepEqual(edgingInScene({ open: true, tags: ["solo"], tag: "edging" }), { active: false, reason: "no-tag" });
    assert.deepEqual(edgingInScene({ open: true, tags: ["edging"], tag: "edging", override: false }), { active: false, reason: "scene-off" });
    assert.deepEqual(edgingInScene({ open: true, tags: [], tag: "", override: true }), { active: true, reason: "scene-on" });
  });

  it("says why", () => {
    assert.equal(edgingSceneText({ active: true, reason: "tag" }, "edging"), "This scene is tagged “edging”: edging is on.");
    assert.equal(edgingSceneText({ active: false, reason: "no-tag" }, "edging"), "This scene isn't tagged “edging”: edging is off.");
    assert.match(edgingSceneText({ active: false, reason: "no-tag" }, ""), /^No edging tag is set/);
  });
});

describe("a scene's edging switch", () => {
  it("is stored with the slowdown in toysync_map and read back", () => {
    let e = withEnabled(undefined, "off");
    assert.deepEqual(e, { enabled: false });
    e = withSlowest(e, "0.25");
    assert.deepEqual(e, { enabled: false, slowest: 0.25 });
    assert.equal(edgingChoice(e!.enabled), "off");
    const stored = serializeSceneMap({ v: 1, offsetMs: 0, devices: {}, edging: e });
    assert.equal(stored, '{"v":1,"offsetMs":0,"devices":{},"edging":{"enabled":false,"slowest":0.25}}');
    assert.deepEqual(parseSceneMap(stored)!.edging, { enabled: false, slowest: 0.25 });
    assert.deepEqual(parseSceneMap({ edging: { enabled: "true" } })!.edging, { enabled: true });
    assert.equal(parseSceneMap({ edging: { enabled: "maybe" } })!.edging, undefined);
    // back to "by the tag" and the plugin setting: nothing left
    assert.equal(withSlowest(withEnabled(e, ""), ""), undefined);
    assert.equal(edgingChoice(undefined), "");
  });
});
