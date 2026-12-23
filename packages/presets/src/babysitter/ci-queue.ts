import { hasRuntimeType, isRuntimeRecord } from "../internal/runtime-type.ts";

/** Queued GitHub Actions runs in a repository at which the host stops refreshing branches. */
export const queuedRunLimit = 20;

/**
 * Whether GitHub Actions has room for one more branch refresh. Every refresh queues a full CI run, so
 * refreshes sent into a long queue delay the checks that let other PRs merge. The count is read once a
 * minute per repository and each admitted refresh adds to it. An unreadable queue admits the refresh.
 */
export function createCiQueueLimit(
  readPage: (path: string, signal: AbortSignal) => Promise<unknown>,
  onReadError: (error: unknown, repository: string) => void,
): (repository: string, signal: AbortSignal) => Promise<boolean> {
  const queuedRuns = new Map<string, { at: number; count: number }>();
  return async (repository, signal) => {
    let queue = queuedRuns.get(repository);
    if (!queue || queue.at < Date.now() - 60_000) {
      const page = await readPage(`repos/${repository}/actions/runs?status=queued&per_page=1`, signal).catch((error: unknown) => {
        signal.throwIfAborted();
        onReadError(error, repository);
        return undefined;
      });
      const concurrentQueue = queuedRuns.get(repository);
      if (concurrentQueue && concurrentQueue !== queue) queue = concurrentQueue;
      else {
        queue = { at: Date.now(), count: isRuntimeRecord(page) && hasRuntimeType(page.total_count, "number") ? page.total_count : 0 };
        queuedRuns.set(repository, queue);
      }
    }
    if (queue.count >= queuedRunLimit) return false;
    queue.count += 1;
    return true;
  };
}
