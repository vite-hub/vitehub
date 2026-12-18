import { agentDiagnostics } from "../agent-diagnostics.ts"
import type { StreamEvent } from "../messages.ts"
import { progressEvents } from "./gateway-key-failover.ts"

/**
 * Run the first Driver. When it fails before any output or tool call, run the next Driver. The error of the last
 * Driver surfaces. An Invocation that the caller aborted does not run again.
 */
export async function* failOverDriver<TDriver>(
  drivers: readonly TDriver[],
  run: (driver: TDriver) => AsyncIterable<StreamEvent>,
  abortSignal: AbortSignal | undefined,
  onFallback: ((event: { error: unknown, from: TDriver, to: TDriver }) => void) | undefined,
): AsyncGenerator<StreamEvent> {
  for (const [index, driver] of drivers.entries()) {
    const next = drivers[index + 1]
    if (next === undefined) return yield* run(driver)
    let progressed = false
    let withheld: Extract<StreamEvent, { type: "error" }> | undefined
    let error: unknown
    try {
      for await (const event of run(driver)) {
        if (progressEvents.has(event.type)) progressed = true
        if (event.type === "error" && !event.recoverable && !progressed) {
          withheld = event
          continue
        }
        yield event
      }
      if (!withheld) return
      if (abortSignal?.aborted) return yield withheld
      error = agentDiagnostics.AGENT_R0726({ message: withheld.error })
    }
    catch (failure) {
      if (progressed || abortSignal?.aborted) {
        if (withheld) yield withheld
        throw failure
      }
      error = failure
    }
    onFallback?.({ error, from: driver, to: next })
  }
}
