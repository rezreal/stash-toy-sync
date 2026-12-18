// Loads the Shockspot's 3D view (plugin/vendor/shockspot3d.js, three.js
// inside, built by build.mjs) once per window, when a preview is first
// opened, from stash's plugin assets like the TCode preview's osr-emu.
import { stashUrl } from "../../stash/url.ts";
import type { ShockspotView } from "./scene.ts";

export const VIEW_ASSET = "plugin/toysync/assets/vendor/shockspot3d.js";
export const VIEW_GLOBAL = "ToySyncShockspot3D";

export interface ViewModule {
  createShockspotView(container: HTMLElement): ShockspotView;
}

interface ScriptEl {
  src: string;
  async: boolean;
  onload: (() => void) | null;
  onerror: (() => void) | null;
  remove(): void;
}

export interface ViewLoaderEnv {
  window: Record<string, unknown>;
  document: { createElement(tag: "script"): unknown; head: { appendChild(el: unknown): unknown } };
  src?: string;
}

const loading = new WeakMap<object, Promise<ViewModule>>();

const found = (win: Record<string, unknown>): ViewModule | undefined => {
  const m = win[VIEW_GLOBAL] as ViewModule | undefined;
  return m && typeof m.createShockspotView === "function" ? m : undefined;
};

export function loadShockspotView(env?: ViewLoaderEnv): Promise<ViewModule> {
  const win = env?.window ?? (globalThis as unknown as Record<string, unknown>);
  const doc = env?.document ?? (globalThis as unknown as { document: ViewLoaderEnv["document"] }).document;
  const ready = found(win);
  if (ready) return Promise.resolve(ready);
  const pending = loading.get(win);
  if (pending) return pending;
  const p = new Promise<ViewModule>((resolve, reject) => {
    const el = doc.createElement("script") as ScriptEl;
    el.src = env?.src ?? stashUrl(VIEW_ASSET);
    el.async = true;
    el.onload = () => {
      const m = found(win);
      if (m) resolve(m);
      else {
        loading.delete(win);
        reject(new Error("3D preview failed to initialise"));
      }
    };
    el.onerror = () => {
      loading.delete(win);
      el.remove();
      reject(new Error("Could not load the 3D preview files"));
    };
    doc.head.appendChild(el);
  });
  loading.set(win, p);
  return p;
}
