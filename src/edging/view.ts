// What the pages say about edging, as plain data. Pure, tested.
import type { EdgingStatus } from "./controller.ts";

/** a threshold is suggested at this share of the highest arousal seen: a little before the point reached */
export const SUGGEST_SHARE = 0.9;

/**
 * The threshold to take from a session played up to the edge with edging
 * off: a little under the highest arousal seen, in 0.1 steps within
 * [min, max]. undefined while nothing worth a threshold was seen.
 */
export function suggestedThreshold(peak: number, min: number, max: number): number | undefined {
  if (!Number.isFinite(peak) || peak < min) return undefined;
  const v = Math.round(peak * SUGGEST_SHARE * 10) / 10;
  return Math.max(min, Math.min(max, v));
}

/** arousal as a share of the threshold, 0..1 (for a meter) */
export function arousalShare(s: EdgingStatus): number {
  if (!(s.threshold > 0) || !Number.isFinite(s.arousal)) return 0;
  return Math.max(0, Math.min(1, s.arousal / s.threshold));
}

const percent = (v: number) => `${Math.round(v * 100)} %`;

export interface EdgingNote {
  text: string;
  /** something the user has to do before anything outputs again */
  attention: boolean;
}

/** one line on what edging is doing; undefined while it is off */
export function edgingNote(s: EdgingStatus | undefined): EdgingNote | undefined {
  if (!s || !s.armed) return undefined;
  const count = s.edges > 0 ? ` (${s.edges} edge${s.edges === 1 ? "" : "s"})` : "";
  switch (s.phase) {
    case "no-sensor":
      return { text: "Edging: no reading from the pressure sensor, so every device is held. Connect the sensor (is it charged?).", attention: true };
    case "cooldown":
      return { text: `Edging: at the edge, holding${count}.`, attention: false };
    case "resuming":
      return { text: `Edging: coming back, output at ${percent(s.gain)}${count}.`, attention: false };
    default:
      return { text: `Edging: arousal ${percent(arousalShare(s))} of the edge${count}.`, attention: false };
  }
}
