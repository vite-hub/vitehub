import { getViteHubErrorShape } from "@vite-hub/runtime"
import { agentDiagnostics } from "../agent-diagnostics.ts"
import type { StreamEvent } from "../messages.ts"
import { progressEvents } from "./gateway-key-failover.ts"

const startedEvents: ReadonlySet<StreamEvent["type"]> = new Set([...progressEvents, "approval-decision", "data-agent-diff", "data-agent-input", "data-agent-plan"])

function started(event: StreamEvent) {
  if (startedEvents.has(event.type)) return true
  if (event.type !== "data-agent-event" || typeof event.data !== "object" || event.data === null) return false
  const kind: unknown = Reflect.get(event.data, "kind")
  return typeof kind === "string" && kind.startsWith("input.")
}

/**
 * Run the first Driver. When it fails before it started the work, run the next Driver. The error of the last Driver
 * surfaces. An Invocation that the caller aborted or that timed out does not run again.
 */
export async function* failOverDriver<TDriver>(
  drivers: readonly TDriver[],
  run: (driver: TDriver) => AsyncIterable<StreamEvent>,
  stopSignal: AbortSignal | undefined,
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
        if (started(event)) progressed = true
        if (event.type === "error" && !event.recoverable && !progressed) {
          withheld = event
          continue
        }
        yield event
      }
      if (!withheld) return
      if (stopSignal?.aborted) return yield withheld
      error = agentDiagnostics.AGENT_R0726({ message: withheld.error })
    }
    catch (failure) {
      if (progressed || stopSignal?.aborted || getViteHubErrorShape(failure)?.code === "AGENT_PLUGIN_PROMPT_DENIED") {
        if (withheld) yield withheld
        throw failure
      }
      error = failure
    }
    onFallback?.({ error, from: driver, to: next })
  }
}
