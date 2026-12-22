import { setTimeout as sleep } from "node:timers/promises";
import { forgeErrorStatus } from "@vite-hub/forge";
import { isNativeError } from "@vite-hub/runtime/internal/runtime-type";

const transientStatuses = new Set([502, 503, 504]);
const transientMessage = /fetch failed|socket hang up|socket disconnected|other side closed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|UND_ERR_/i;
const retryDelaysMs = [1000, 3000];

/** Provider teardown can wrap the original turn failure alongside several cleanup errors. */
export function errorCauses(error: unknown): unknown[] {
  const causes = new Set([error]);
  for (const candidate of causes) {
    if (!(candidate instanceof Error)) continue;
    if (candidate.cause !== undefined) causes.add(candidate.cause);
    if (candidate instanceof AggregateError) for (const inner of candidate.errors) causes.add(inner);
  }
  return [...causes];
}

/**
 * A dropped connection, a request timeout, or a gateway error from GitHub or a provider. It says nothing
 * about the pull request, so the same request can succeed a moment later.
 */
export function isTransientNetworkError(error: unknown): boolean {
  for (const current of errorCauses(error)) {
    if (!(current instanceof Error)) continue;
    if (current.name === "ForgeNetworkError" || current.name === "ForgeTimeoutError") return true;
    const status = forgeErrorStatus(current);
    if (status !== undefined && transientStatuses.has(status)) return true;
    const code = "code" in current ? String(current.code) : "";
    if (transientMessage.test(`${current.message} ${code}`)) return true;
  }
  return false;
}

/** Runs a read again after 1 and 3 seconds while it fails with a transient network error. */
export async function retryTransient<T>(read: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    try {
      return await read();
    } catch (error) {
      const delay = retryDelaysMs[attempt];
      if (delay === undefined || signal?.aborted || !isTransientNetworkError(error)) throw error;
      await sleep(delay, undefined, { signal });
    }
  }
}

export function isAbortError(error: unknown): boolean {
  return isNativeError(error) && error.name === "AbortError";
}
