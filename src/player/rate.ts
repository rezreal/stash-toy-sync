// Puts edging's slowdown on stash's scene player: a factor on the playback
// speed the user chose, and a pause for factor 0. DOM access only through the
// root passed in (playback.ts); testable with plain objects.
//
// - The user's own speed (stash's speed menu) is the base: the video plays at
//   base × factor. A rate the plugin didn't set is the user's: it becomes the
//   new base. Factor 1 (or null) gives the base back and stops writing.
// - Factor 0 pauses the video, and only a video the plugin paused is started
//   again when the factor rises. Pressing play during such a pause wins: the
//   plugin doesn't pause again until the factor has risen above 0 once.
// - The <video> can be replaced: everything is looked up on every call.
import { findPlayer, findVideo, gettersOf, rateOf, type GettersOption, type PlayerLike, type RootLike, type VideoLike } from "./playback.ts";

export interface PlaybackRateControl {
  /** the factor on the user's speed: 0 = pause, 1 or null = the user's speed, untouched */
  set(factor: number | null): void;
  /** the rate the user chose (what factor 1 plays at) */
  base(): number;
}

export interface PlaybackRateOptions {
  root: () => RootLike | null;
  /** a function is asked on every call (the playback source can change) */
  getters?: GettersOption;
  log?: Pick<Console, "warn">;
}

/** browsers play no slower than this */
export const MIN_RATE = 0.0625;
const SAME = 0.001;

type WritableVideo = VideoLike & { playbackRate?: number; pause?(): void; play?(): unknown };
type WritablePlayer = PlayerLike & { playbackRate?(rate?: number): number; pause?(): void; play?(): unknown };

export function createPlaybackRateControl(opts: PlaybackRateOptions): PlaybackRateControl {
  const getters = () => gettersOf(opts.getters);
  const log = opts.log ?? console;
  let base = 1;
  /** the rate this control last wrote; undefined = it isn't controlling the rate */
  let applied: number | undefined;
  /** the video is paused because of factor 0 */
  let pausedByUs = false;
  /** the user pressed play during such a pause: no more pausing until the factor rises */
  let pauseOverridden = false;

  function writeRate(video: WritableVideo, player: WritablePlayer | null, rate: number): void {
    try {
      if (player && typeof player.playbackRate === "function") player.playbackRate(rate);
      else video.playbackRate = rate;
    } catch (err) {
      log.warn("[toysync] setting the playback rate failed", err);
    }
  }

  function pause(video: WritableVideo, player: WritablePlayer | null): void {
    try {
      if (player && typeof player.pause === "function") player.pause();
      else video.pause?.();
    } catch (err) {
      log.warn("[toysync] pausing the video failed", err);
    }
  }

  function play(video: WritableVideo, player: WritablePlayer | null): void {
    try {
      const p = player && typeof player.play === "function" ? player.play() : video.play?.();
      if (p && typeof (p as Promise<void>).catch === "function") {
        (p as Promise<void>).catch((err: unknown) => log.warn("[toysync] resuming the video failed", err));
      }
    } catch (err) {
      log.warn("[toysync] resuming the video failed", err);
    }
  }

  return {
    set(factor) {
      const root = opts.root();
      const video = findVideo(root) as WritableVideo | null;
      if (!video) {
        applied = undefined;
        pausedByUs = false;
        return;
      }
      const player = findPlayer(root, getters()) as WritablePlayer | null;
      const current = rateOf(video, player);
      // a rate this control didn't set is the user's choice
      if (applied === undefined || Math.abs(current - applied) > SAME) base = current;

      const f = factor === null || !Number.isFinite(factor) ? 1 : factor;
      if (pausedByUs && !video.paused) {
        // the user pressed play while paused at the edge
        pausedByUs = false;
        pauseOverridden = true;
      }
      if (f <= 0) {
        if (!pausedByUs && !pauseOverridden && !video.paused) {
          pausedByUs = true;
          pause(video, player);
        }
        return;
      }
      pauseOverridden = false;
      if (pausedByUs) {
        pausedByUs = false;
        if (video.paused) play(video, player);
      }
      if (f >= 1) {
        if (applied !== undefined && Math.abs(current - base) > SAME) writeRate(video, player, base);
        applied = undefined;
        return;
      }
      const target = Math.max(MIN_RATE, base * f);
      if (Math.abs(current - target) > SAME) writeRate(video, player, target);
      applied = target;
    },
    base: () => base,
  };
}
