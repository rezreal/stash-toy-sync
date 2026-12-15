// Mounted next to stash's ScenePlayer (see patch.tsx). Loads the scene's
// funscript and hands the scene and the page's video to the playback host
// (host.ts), which binds the scene (script + stored mapping) to the devices,
// ticks the sync engine from the player every TICK_MS and feeds the playback
// clock the media events; shows the bar. stash keeps ScenePlayer (and so
// this slot) mounted across scene changes; the script follows scene.id.
import { loadFunscript } from "../funscript/load.ts";
import { fileKeyOf, type StashFileLike } from "../mapping/sceneMap.ts";
import type { Funscript } from "../funscript/parse.ts";
import { getRuntime } from "../runtime.ts";
import { isSensor } from "../devices/sensor.ts";
import { useBinder, useDeviceEntries, useEdging, useGain, useSyncedSettings } from "../ui/hooks.ts";
import { pageVideoSource } from "./pageSource.ts";
import { ToySyncBar } from "./ToySyncBar.tsx";
import { linkedTracks, shouldRender, type ScriptState } from "./view.ts";
import { tagNames } from "../edging/scene.ts";

export interface StashScene {
  id?: string;
  title?: string;
  interactive?: boolean;
  /** stash's SceneData fragment carries both */
  custom_fields?: Record<string, unknown> | null;
  files?: (StashFileLike & { duration?: number; path?: string })[] | null;
  /** stash's SceneData fragment: SlimTagData */
  tags?: ({ name?: string | null; aliases?: (string | null)[] | null } | null)[] | null;
}

interface ScriptLoad {
  sceneId?: string;
  state: ScriptState;
  script?: Funscript;
}

function useFunscript(sceneId: string | undefined): ScriptLoad {
  const [load, setLoad] = React.useState<ScriptLoad>({ state: "none" });
  React.useEffect(() => {
    if (!sceneId) {
      setLoad({ state: "none" });
      return;
    }
    let alive = true;
    setLoad({ sceneId, state: "loading" });
    loadFunscript(sceneId).then(
      (f) => {
        if (!alive) return;
        // a stroke, or embedded axes (e-stim scripts may have no stroke at all)
        const usable = f && (f.actions.length > 0 || f.axes.size > 0);
        setLoad(usable ? { sceneId, state: "ready", script: f } : { sceneId, state: "missing" });
      },
      (err: unknown) => {
        if (!alive) return;
        console.warn("[toysync] funscript failed to load", err);
        setLoad({ sceneId, state: "error" });
      },
    );
    return () => {
      alive = false;
    };
  }, [sceneId]);
  return load;
}

export function ToySyncSlot(props: { scene?: StashScene }) {
  const rt = getRuntime();
  useSyncedSettings(rt);
  const entries = useDeviceEntries(rt.manager);
  const gain = useGain(rt.gains);
  const edging = useEdging(rt.edging);
  useBinder(rt.binder);
  const interactive = props.scene?.interactive === true;
  const sceneId = props.scene?.id != null ? String(props.scene.id) : undefined;
  const load = useFunscript(interactive ? sceneId : undefined);

  // the scene page's binding: its scene (stored mapping, script, tags) and
  // its video. The playback host applies it (mapping, engine, devices, the
  // open scene, the tick and the clock), unless an external playback (VR)
  // has the devices just now.
  const source = React.useMemo(() => pageVideoSource(), []);
  const fields = props.scene?.custom_fields ?? undefined;
  const fieldsKey = JSON.stringify(fields ?? null);
  const fileKey = fileKeyOf(props.scene?.files?.[0]);
  const title = props.scene?.title || undefined;
  const tags = tagNames(props.scene?.tags);
  const tagsKey = JSON.stringify(tags);
  React.useEffect(() => {
    const ready = load.sceneId === sceneId && load.state === "ready";
    rt.host.set("page", {
      source,
      ...(sceneId
        ? {
            scene: {
              sceneId,
              interactive,
              scriptState: load.state,
              ...(ready && load.script ? { script: load.script } : {}),
              ...(title ? { title } : {}),
              ...(tags.length > 0 ? { tags } : {}),
              fields,
              fileKey,
            },
          }
        : {}),
    });
  }, [rt, source, sceneId, interactive, load, title, tagsKey, fieldsKey, fileKey]);
  // unmount: the page's binding goes (every device stops unless an external playback has them)
  React.useEffect(() => () => rt.host.set("page", undefined), [rt, source]);

  // devices paired on an earlier visit reconnect without a click
  React.useEffect(() => {
    if (interactive) void rt.manager.resumeAll();
  }, [rt, interactive]);

  // read on every render: useBinder re-renders when the mappings change
  const tracks = (instanceId: string) => {
    const d = rt.manager.device(instanceId);
    if (!d || isSensor(d) || rt.binder.sceneId() !== sceneId) return undefined;
    return linkedTracks(
      rt.binder.mappingFor(d),
      rt.binder.channels().map((c) => c.id),
    );
  };
  const onStop = React.useCallback(() => {
    // Stop means stopped: output 0 everywhere and disconnect, so the next tick can't start it again
    rt.engine.stop();
    rt.manager.stopAll();
    rt.manager.disconnectAll();
  }, [rt]);

  if (!shouldRender(interactive, entries)) return null;
  return (
    <ToySyncBar
      entries={entries}
      interactive={interactive}
      scriptState={load.state}
      gain={gain}
      edging={edging}
      tracks={tracks}
      onStop={onStop}
    />
  );
}
