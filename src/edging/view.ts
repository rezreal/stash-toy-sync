// What the pages say about edging, as plain data. Pure, tested.
import type { EdgingStatus } from "./controller.ts";

/** a threshold is suggested at this share of the highest density seen: a little before the point reached */
export const SUGGEST_SHARE = 0.9;

/**
 * The threshold to take from a session played up to the edge with edging
 * off: a little under the highest density seen, in whole contractions per
 * minute within [min, max]. undefined while nothing worth a threshold was seen.
 */
export function suggestedThreshold(peak: number, min: number, max: number): number | undefined {
  if (!Number.isFinite(peak) || peak < min) return undefined;
  const v = Math.round(peak * SUGGEST_SHARE);
  return Math.max(min, Math.min(max, v));
}

/** the density as a share of the threshold, 0..1 (for a meter) */
export function densityShare(s: EdgingStatus): number {
  if (!(s.threshold > 0) || !Number.isFinite(s.density)) return 0;
  return Math.max(0, Math.min(1, s.density / s.threshold));
}

/** "14 per minute" */
export function densityText(v: number): string {
  return `${Math.round(v)} per minute`;
}

const percent = (v: number) => `${Math.round(v * 100)} %`;
/** ", video at 60 %" while edging slows the video, else nothing */
const speed = (s: EdgingStatus) => (s.rate > 0 && s.rate < 1 ? `, video at ${percent(s.rate)}` : "");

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
      return { text: `Edging: at the edge, holding${s.rate === 0 ? ", video paused" : speed(s)}${count}.`, attention: false };
    case "resuming":
      return { text: `Edging: coming back, output at ${percent(s.gain)}${speed(s)}${count}.`, attention: false };
    default:
      return { text: `Edging: ${Math.round(s.density)} of ${s.threshold} contractions per minute${speed(s)}${count}.`, attention: false };
  }
}

/** a slowest-playback value in words */
export function slowestText(v: number): string {
  if (!(v < 1)) return "no slowdown";
  if (!(v > 0)) return "pause at the edge";
  return `slows to ${Math.round(v * 100) / 100}×`;
}

/** the slowest-playback choices of a scene: what the plugin setting says, then fixed values (and the scene's own, if it is none of them) */
export const SLOWEST_CHOICES: readonly number[] = [1, 0.75, 0.5, 0.33, 0.25, 0.2, 0.1, 0];

export function slowestOptions(setting: number, current: number | undefined): { value: string; label: string }[] {
  const values = [...SLOWEST_CHOICES];
  if (current !== undefined && !values.includes(current)) values.push(current);
  values.sort((a, b) => b - a);
  return [
    { value: "", label: `Plugin setting (${slowestText(setting)})` },
    ...values.map((v) => ({ value: String(v), label: slowestText(v).replace(/^./, (c) => c.toUpperCase()) })),
  ];
}
