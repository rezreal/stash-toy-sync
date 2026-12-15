// stash's scene page player as a VideoSource for the playback host
// (host.ts): its root is <video-js id="VideoJsPlayer"> (re-queried on every
// call: the <video> inside is replaced on some player re-inits), its media
// events come from a capturing listener on the document (media events don't
// bubble), filtered to that root.
import type { VideoSource } from "./host.ts";
import { playerGetters } from "./getters.ts";
import { VIDEO_PLAYER_ID, type RootLike } from "./playback.ts";

export const MEDIA_EVENTS = ["pause", "play", "playing", "ended", "seeking", "seeked", "waiting", "emptied"] as const;

export function pageVideoSource(doc: Document = document): VideoSource {
  const root = () => doc.getElementById(VIDEO_PLAYER_ID);
  return {
    root: () => root() as unknown as RootLike | null,
    getters: playerGetters(),
    onMedia(cb) {
      const listener = (e: Event) => {
        const r = root();
        if (r && e.target instanceof Node && r.contains(e.target)) cb(e.type);
      };
      for (const name of MEDIA_EVENTS) doc.addEventListener(name, listener, true);
      return () => {
        for (const name of MEDIA_EVENTS) doc.removeEventListener(name, listener, true);
      };
    },
  };
}
