// Toy Sync's own copy of the parts of stash-webxr's window.stashXR it uses
// (no import across plugins; stash-webxr's README, "Contract for other
// plugins", is the reference). Everything here is optional and feature
// detected member by member: without stash-webxr, or with a version that
// lacks a member, Toy Sync behaves as if it weren't there.

export interface XRPlaybackInfo {
  sceneId: string;
  /** the element with the real clock (currentTime, paused, seeking, playbackRate) */
  video: HTMLVideoElement;
  /** "library": stash-webxr's in-VR player; "page": focus mode on the scene page's own <video> */
  source: "library" | "page";
}

export interface XRHudHandle {
  update(): void;
  onSelect(cb: (x: number, y: number) => void): () => void;
  remove(): void;
}

/** the session's console colors ("#rrggbb"), stash-webxr 0.8.0+; text colors read on surface */
export interface XRPalette {
  dark?: boolean;
  surface?: string;
  edge?: string;
  text?: string;
  muted?: string;
  accent?: string;
  error?: string;
}

export interface StashXRLike {
  version?: number;
  onSession?(cb: (session: unknown | null) => void): () => void;
  playback?(): XRPlaybackInfo | null;
  onPlayback?(cb: (p: XRPlaybackInfo | null) => void): () => void;
  hud?(canvas: HTMLCanvasElement, opts?: { placement?: "below"; widthM?: number }): XRHudHandle;
  palette?(): XRPalette | null;
}

export const STASHXR_READY_EVENT = "stashxr:ready";
