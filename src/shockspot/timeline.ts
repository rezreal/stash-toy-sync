// What the preview's timeline under the 3D view plots: the script ahead and
// behind as rod positions (mm), and the band of the stroke it is drawn in.
// Pure; Preview.tsx draws it on a canvas.
import type { Point } from "../blestroker/planner.ts";
import { reach, targetMm, type ShockspotSettings } from "./motion.ts";

export const TIMELINE_BEFORE_MS = 2000;
export const TIMELINE_AFTER_MS = 4000;

export interface TimelinePoint {
  /** ms relative to now (negative = past) */
  dt: number;
  mm: number;
}

/** the script around script time t as rod positions, with one point beyond each edge so the line runs to it */
export function scriptSeries(points: readonly Point[], t: number, s: ShockspotSettings): TimelinePoint[] {
  if (!points.length || !Number.isFinite(t)) return [];
  const from = t - TIMELINE_BEFORE_MS;
  const to = t + TIMELINE_AFTER_MS;
  let lo = 0;
  let hi = points.length;
  // the first point at or after `from`
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid]!.at < from) lo = mid + 1;
    else hi = mid;
  }
  const out: TimelinePoint[] = [];
  for (let i = Math.max(0, lo - 1); i < points.length; i++) {
    const p = points[i]!;
    out.push({ dt: p.at - t, mm: targetMm(p.pos, s) });
    if (p.at > to) break;
  }
  return out;
}

/** the mm range drawn: from a little before the entry point to a little beyond what the settings ask for */
export function timelineBand(s: ShockspotSettings, rodMm: number): { topMm: number; bottomMm: number } {
  const r = reach(s);
  const want = s.originMm + s.depthMm;
  const top = Math.min(s.originMm, rodMm) - 8;
  const bottom = Math.max(want, r.farMm, rodMm) + 8;
  return { topMm: Math.max(-8, top), bottomMm: Math.max(top + 20, bottom) };
}
