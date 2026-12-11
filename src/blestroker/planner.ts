// Turns the mapped script into moves for a stroker that takes "go to P
// within T ms": at every script point the toy is sent the next point and the
// time left until it. Pure.
//
// - A move is sent once per target point; the next one goes out when the
//   script passes that point.
// - Moves are at least minIntervalMs apart: a point coming sooner is waited
//   for, and when the wait is over the toy aims at whatever point is next
//   then (so very fast strokes are thinned out; the toys can't follow them
//   anyway).
// - The duration is real time: script time left divided by the playback rate.

/** one mapped point: script ms, position 0..1 */
export interface Point {
  at: number;
  pos: number;
}

/** index of the first point after t (points sorted by time); points.length when none */
export function firstAfter(points: readonly Point[], t: number): number {
  let lo = 0;
  let hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid]!.at <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** the position the script has at t (linear between points, held before the first and after the last) */
export function positionAt(points: readonly Point[], t: number): number | undefined {
  const n = points.length;
  if (n === 0) return undefined;
  const j = firstAfter(points, t);
  if (j === 0) return points[0]!.pos;
  if (j >= n) return points[n - 1]!.pos;
  const a = points[j - 1]!;
  const b = points[j]!;
  const dt = b.at - a.at;
  return dt <= 0 ? b.pos : a.pos + ((b.pos - a.pos) * (t - a.at)) / dt;
}

export interface PlannerState {
  /** script ms of the point the toy is heading to (-Infinity: none) */
  headingAt: number;
  /** real ms (the device's clock) of the last move sent (-Infinity: none) */
  sentAt: number;
}

export const IDLE: PlannerState = Object.freeze({ headingAt: -Infinity, sentAt: -Infinity });

export interface Move {
  to: number;
  /** real ms the move should take */
  ms: number;
  /** the point it aims at */
  at: number;
}

/**
 * The move to send now, if any: script time t, real time now, playback rate.
 * Undefined while the toy is already heading to the next point, the last
 * move was less than minIntervalMs ago, or the script has no point left.
 */
export function nextMove(
  points: readonly Point[],
  t: number,
  now: number,
  rate: number,
  state: PlannerState,
  minIntervalMs: number,
): Move | undefined {
  const j = firstAfter(points, t);
  if (j >= points.length) return undefined;
  const p = points[j]!;
  if (p.at <= state.headingAt) return undefined;
  if (now - state.sentAt < minIntervalMs) return undefined;
  const r = rate > 0 && Number.isFinite(rate) ? rate : 1;
  return { to: p.pos, ms: Math.max(1, (p.at - t) / r), at: p.at };
}
