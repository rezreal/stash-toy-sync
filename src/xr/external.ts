// The external binding: a scene stash-webxr's in-VR player plays on a
// <video> of its own (src/xr/follow.ts reports it), bound to the devices as
// if it played on the scene page. The playback host (src/player/host.ts)
// lets it win over the scene page while it exists, and does the rest
// (mapping, engine, self-timed devices, edging, the clock) from this
// element.
//
// No scene page props here, so the scene comes from stash: its details over
// GraphQL (interactive, custom fields, first file, tags), its funscript like
// the page's (only for interactive scenes), and the plugin settings (no
// Toy Sync page may have read them in this tab yet). Until the details are
// in, the scene is bound without a script: the devices stay at 0. A newer
// report (or none) makes older answers moot.
import { tagNames } from "../edging/scene.ts";
import type { Funscript } from "../funscript/parse.ts";
import { fileKeyOf } from "../mapping/sceneMap.ts";
import type { Binding, PlaybackHost, SceneSpec, VideoSource } from "../player/host.ts";
import { MEDIA_EVENTS } from "../player/pageSource.ts";
import type { RootLike } from "../player/playback.ts";
import type { StashScene } from "../player/ToySyncSlot.tsx";
import type { LibraryPlayback } from "./follow.ts";

/** an element outside the page as a VideoSource: the element is its own root, its media events come from it directly */
export function elementSource(video: HTMLVideoElement): VideoSource {
  return {
    root: () => video as unknown as RootLike,
    getters: [],
    onMedia(cb) {
      const listener = (e: Event) => cb(e.type);
      for (const name of MEDIA_EVENTS) video.addEventListener(name, listener);
      return () => {
        for (const name of MEDIA_EVENTS) video.removeEventListener(name, listener);
      };
    },
  };
}

export interface ExternalBindingDeps {
  host: Pick<PlaybackHost, "set">;
  loadScene(sceneId: string): Promise<StashScene | undefined>;
  loadScript(sceneId: string): Promise<Funscript | undefined>;
  /** reads the plugin settings from stash and applies them */
  loadSettings(): Promise<void>;
  /** devices paired earlier reconnect without a click */
  resumeAll(): void;
  log?: Pick<Console, "warn">;
}

export interface ExternalBinding {
  /** what the in-VR player plays now (null: nothing) */
  follow(p: LibraryPlayback | null): void;
}

export function createExternalBinding(deps: ExternalBindingDeps): ExternalBinding {
  const log = deps.log ?? console;
  let token = 0;

  return {
    follow(p) {
      const mine = ++token;
      if (!p) {
        deps.host.set("external", undefined);
        return;
      }
      const source = elementSource(p.video);
      let spec: SceneSpec = { sceneId: p.sceneId, interactive: false, scriptState: "loading" };
      const push = (next: SceneSpec) => {
        if (mine !== token) return false;
        spec = next;
        const b: Binding = { source, scene: spec };
        deps.host.set("external", b);
        return true;
      };
      push(spec);
      void (async () => {
        const settings = deps.loadSettings().catch((err: unknown) => log.warn("[toysync] plugin settings could not be read", err));
        let scene: StashScene | undefined;
        try {
          scene = await deps.loadScene(p.sceneId);
        } catch (err) {
          log.warn("[toysync] the VR scene's details could not be read: the devices stay off", err);
        }
        if (mine !== token) return;
        if (!scene) {
          push({ ...spec, scriptState: "error" });
          return;
        }
        const interactive = scene.interactive === true;
        const tags = tagNames(scene.tags);
        const title = scene.title || undefined;
        const base: SceneSpec = {
          sceneId: p.sceneId,
          interactive,
          scriptState: interactive ? "loading" : "none",
          ...(title ? { title } : {}),
          ...(tags.length > 0 ? { tags } : {}),
          fields: scene.custom_fields ?? null,
          fileKey: fileKeyOf(scene.files?.[0]),
        };
        if (!push(base) || !interactive) return;
        deps.resumeAll();
        await settings;
        if (mine !== token) return;
        try {
          const f = await deps.loadScript(p.sceneId);
          // a stroke, or embedded axes (e-stim scripts may have no stroke at all)
          const usable = f && (f.actions.length > 0 || f.axes.size > 0);
          push(usable ? { ...base, scriptState: "ready", script: f } : { ...base, scriptState: "missing" });
        } catch (err) {
          log.warn("[toysync] funscript failed to load", err);
          push({ ...base, scriptState: "error" });
        }
      })();
    },
  };
}
