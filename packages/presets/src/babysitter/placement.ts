import type { GitHubInstallSlots } from "../github/index.ts";
import { Diagnostic } from "nostics";

import { presetsErrorDiagnostics } from "../error-diagnostics.ts";

/**
 * Thrown by `placement.place()` when no host can take the pass now. The pull request waits
 * `retryAfterMs` and is claimed again, without a failure or a no-progress strike.
 */
export class BabysitterPlacementCapacityError extends Diagnostic {
  constructor(reason: string, readonly retryAfterMs = 30_000) {
    const { code, docs, fix, why } = presetsErrorDiagnostics.PRESETS_BABYSITTER_PLACEMENT_CAPACITY({ reason });
    super({ code, docs, fix, why }, BabysitterPlacementCapacityError);
    this.name = "BabysitterPlacementCapacityError";
  }
}

/** Matches by name too, so an error from another copy of this package still counts. */
export function isBabysitterPlacementCapacityError(error: unknown): error is BabysitterPlacementCapacityError {
  return error instanceof Error && error.name === "BabysitterPlacementCapacityError";
}

/** Recheck local capacity after checkout and after waiting for a shared install slot. */
export function localPassAdmission(slots: GitHubInstallSlots, paused?: () => boolean): { check(): void; initial: GitHubInstallSlots } {
  function check() {
    if (paused?.()) throw new BabysitterPlacementCapacityError("Local passes are paused while slow webhooks coincide with high I/O pressure.");
  }
  const initial: GitHubInstallSlots = {
    async acquire(signal) {
      check();
      const release = await slots.acquire(signal);
      try { check(); }
      catch (error) { release(); throw error; }
      return release;
    },
  };
  return { check, initial };
}
