// Whether edging is active in the open scene: only in scenes that carry the
// edging tag (the `edgingTag` setting, "edging" by default), unless the scene's
// own mapping says otherwise (toysync_map `edging.enabled`). Outside such
// scenes edging is off, whatever other plugins say. Pure.
import type { SceneEdging } from "../mapping/sceneMap.ts";

/** the names and aliases of a scene's tags as stash sends them (SlimTagData), without blanks */
export function tagNames(tags: readonly ({ name?: string | null; aliases?: readonly (string | null)[] | null } | null)[] | null | undefined): string[] {
  const out: string[] = [];
  for (const t of tags ?? []) {
    if (!t) continue;
    for (const n of [t.name, ...(t.aliases ?? [])]) {
      const v = typeof n === "string" ? n.trim() : "";
      if (v && !out.includes(v)) out.push(v);
    }
  }
  return out;
}

const norm = (s: string) => s.trim().toLowerCase();

/** the scene carries the tag (name or alias, case ignored); never for an empty tag setting */
export function hasTag(tags: readonly string[] | undefined, tag: string): boolean {
  const want = norm(tag);
  return want !== "" && (tags ?? []).some((t) => norm(t) === want);
}

/** why edging is (not) active in the open scene */
export type EdgingSceneReason = "no-scene" | "tag" | "no-tag" | "scene-on" | "scene-off";

export interface EdgingSceneState {
  active: boolean;
  reason: EdgingSceneReason;
}

export function edgingInScene(opts: { open: boolean; tags?: readonly string[]; tag: string; override?: boolean }): EdgingSceneState {
  if (!opts.open) return { active: false, reason: "no-scene" };
  if (opts.override === true) return { active: true, reason: "scene-on" };
  if (opts.override === false) return { active: false, reason: "scene-off" };
  return hasTag(opts.tags, opts.tag) ? { active: true, reason: "tag" } : { active: false, reason: "no-tag" };
}

/** the reason in words, for the pages */
export function edgingSceneText(state: EdgingSceneState, tag: string): string {
  const quoted = tag.trim() ? `“${tag.trim()}”` : "";
  switch (state.reason) {
    case "no-scene":
      return "Edging applies only while a scene plays.";
    case "tag":
      return `This scene is tagged ${quoted}: edging is on.`;
    case "no-tag":
      return quoted ? `This scene isn't tagged ${quoted}: edging is off.` : "No edging tag is set: edging is off unless a scene switches it on.";
    case "scene-on":
      return "Edging is switched on for this scene.";
    case "scene-off":
      return "Edging is switched off for this scene.";
  }
}

/** the scene tab's on/off choice for a stored override: "" = by the tag */
export function edgingChoice(enabled: boolean | undefined): "" | "on" | "off" {
  return enabled === true ? "on" : enabled === false ? "off" : "";
}

/** a scene's edging overrides with the on/off choice applied; undefined when nothing is left */
export function withEnabled(current: SceneEdging | undefined, choice: string): SceneEdging | undefined {
  const next: SceneEdging = { ...current };
  if (choice === "on") next.enabled = true;
  else if (choice === "off") next.enabled = false;
  else delete next.enabled;
  return Object.keys(next).length > 0 ? next : undefined;
}

/** a scene's edging overrides with a slowest-playback choice applied ("" = the plugin setting) */
export function withSlowest(current: SceneEdging | undefined, choice: string): SceneEdging | undefined {
  const next: SceneEdging = { ...current };
  const v = choice === "" ? undefined : Number(choice);
  if (v === undefined || !Number.isFinite(v)) delete next.slowest;
  else next.slowest = v;
  return Object.keys(next).length > 0 ? next : undefined;
}
