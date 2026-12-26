import { hasRuntimeType, isRuntimeRecord } from "../internal/runtime-type.ts";

/** Queued GitHub Actions runs in a repository at which the host stops refreshing branches. */
export const queuedRunLimit = 20;

const queuedRunMaxAgeMs = 24 * 3_600_000;

/** How long past its retry time a PR may stay parked for room. Then it wakes as it did before the host read the queue. */
export const queueParkLimitMs = 30 * 60_000;

/**
 * Whether GitHub Actions has room for one more branch refresh. Every refresh queues a full CI run, so
 * refreshes sent into a long queue delay the checks that let other PRs merge. The count is read once a
 * minute per repository and each admitted refresh adds to it. Only runs created in the last 24 hours
 * count: GitHub does not start a run that waited longer, and such a run stays listed as queued for ever.
 * An unreadable queue admits the refresh.
 *
 * `hold` keeps the place for the PR: the host asks with it before it wakes a PR that waits for room, and
 * the pass that then refreshes the branch uses that place instead of a second one.
 */
export function createCiQueueLimit(
  readPage: (path: string, signal: AbortSignal) => Promise<unknown>,
  onReadError: (error: unknown, repository: string) => void,
): (repository: string, pullRequest: number, signal: AbortSignal, hold?: boolean, deadline?: AbortSignal) => Promise<boolean> {
  const queuedRuns = new Map<string, { at: number; count: number | undefined; held: Set<number> }>();
  return async (repository, pullRequest, signal, hold = false, deadline) => {
    let queue = queuedRuns.get(repository);
    if (!queue || queue.at < Date.now() - 60_000) {
      const readSignal = hold ? AbortSignal.any([signal, deadline ?? AbortSignal.timeout(5_000)]) : signal;
      if (readSignal.aborted) {
        signal.throwIfAborted();
        queuedRuns.set(repository, { at: Date.now(), count: undefined, held: new Set() });
        return true;
      }
      const since = new Date(Math.floor((Date.now() - queuedRunMaxAgeMs) / 3_600_000) * 3_600_000).toISOString().replace(".000Z", "Z");
      const page = await readPage(`repos/${repository}/actions/runs?status=queued&per_page=1&created=${encodeURIComponent(`>=${since}`)}`, readSignal).catch((error: unknown) => {
        signal.throwIfAborted();
        onReadError(error, repository);
        return undefined;
      });
      const concurrentQueue = queuedRuns.get(repository);
      if (concurrentQueue && concurrentQueue !== queue) queue = concurrentQueue;
      else {
        queue = { at: Date.now(), count: isRuntimeRecord(page) && hasRuntimeType(page.total_count, "number") ? page.total_count : undefined, held: new Set() };
        queuedRuns.set(repository, queue);
      }
    }
    if (queue.count === undefined) return true;
    if (queue.held.has(pullRequest)) {
      if (!hold) queue.held.delete(pullRequest);
      return true;
    }
    if (queue.count >= queuedRunLimit) return false;
    queue.count += 1;
    if (hold) queue.held.add(pullRequest);
    return true;
  };
}
