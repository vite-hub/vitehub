/*
 * Wait for a read or a shared task without canceling its producer.
 * Callers must await Store mutations through completion.
 */
import { workspaceError } from "../core/errors.ts"

export function throwIfAborted(signal: AbortSignal | undefined) {
  if (!signal?.aborted) return
  throw signal.reason instanceof Error
    ? signal.reason
    : workspaceError("[vitehub] Workspace source materialization aborted.")
}

export async function waitForMaterialization<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return await pending
  if (signal.aborted) {
    pending.catch(() => {})
    throw signal.reason
  }
  let removeAbortListener = () => {}
  const aborted = new Promise<never>((_resolve, reject) => {
    const onAbort = () => reject(signal.reason)
    signal.addEventListener("abort", onAbort, { once: true })
    removeAbortListener = () => signal.removeEventListener("abort", onAbort)
    if (signal.aborted) onAbort()
  })
  try {
    return await Promise.race([pending, aborted])
  }
  finally {
    removeAbortListener()
  }
}
