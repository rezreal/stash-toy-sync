// A knock on the way to the edge: while release is denied, every device that
// has a nudge gives one (the e-stim devices' sharp burst at the calibrated
// nudge level) when the contraction density reaches the configured share of the threshold:
// below 1 on the approach, at 1 when the edge itself is taken, at 0 never.
// It goes through the same limiter as nudges other plugins ask for (cooldown,
// per minute, a scene must be open), so it never escalates. Edging's own hold
// doesn't silence it: a nudge doesn't pass through the gain.
import type { NudgeLimiter } from "../sync/nudge.ts";
import type { ApproachEvent, EdgeEvent } from "./controller.ts";

export interface KnockDeps {
  edging: {
    onApproach(cb: (e: ApproachEvent) => void): () => void;
    onEdge(cb: (e: EdgeEvent) => void): () => void;
  };
  /** the share of the threshold the nudge comes at: 0 = never, 1 = at the edge */
  share(): number;
  nudges: Pick<NudgeLimiter, "request">;
  /** one nudge on every device that has one; returns how many nudged */
  nudgeAll(): number;
  sceneOpen(): boolean;
}

/** nudges on every approach (or edge) the limiter lets through; returns an unsubscribe */
export function knockOnEdge(deps: KnockDeps): () => void {
  const knock = (what: string) => {
    const decision = deps.nudges.request(deps.sceneOpen());
    if (!decision.ok) {
      console.info(`[toysync] no nudge for ${what}: ${decision.dropped}`);
      return;
    }
    deps.nudgeAll();
  };
  const offApproach = deps.edging.onApproach(() => knock("the approach to an edge"));
  const offEdge = deps.edging.onEdge((e) => {
    if (deps.share() >= 1) knock(`edge ${e.edges}`);
  });
  return () => {
    offApproach();
    offEdge();
  };
}
