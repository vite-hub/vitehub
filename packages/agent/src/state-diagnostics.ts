import { withFix } from "@vite-hub/internal/diagnostics"
import { defineDiagnostics } from "./lazy-diagnostics.ts"
import { agentDiagnosticOptions } from "./agent-diagnostic-options.ts"

const stateDisconnected = withFix("Call connect() on the Agent State before you use it. A Channel does this when it starts, so check that your code does not use the State before that.")

export const stateDiagnostics = /*#__PURE__*/ defineDiagnostics({
  ...agentDiagnosticOptions,
  codes: {
    AGENT_R0582: withFix("Clear the Agent State queue of the thread, because it has an entry that a different ViteHub version or another process wrote."),
    AGENT_R0583: withFix("Use an Agent State adapter with queuePeek() and queueReplaceHead(), or remove messages.durable or concurrency: \"steer\" from the Channel."),
    AGENT_R0787: stateDisconnected,
    AGENT_R0847: withFix("Add the CHAT_STATE Durable Object binding to the Cloudflare Worker, or pass namespace to the Cloudflare Agent State."),
    AGENT_R0848: stateDisconnected,
    AGENT_R0851: stateDisconnected,
    AGENT_R0853: stateDisconnected,
    AGENT_R0854: stateDisconnected,
    // Named errors. Keep these codes in alphabetical order.
    AGENT_STATE_ATOMIC_LOCK_MISSING: {
      why: "[vitehub] This operation requires State with atomic lease-fenced cache mutations (mutateWithLock).",
      fix: "Use an Agent State provider that has `mutateWithLock()`, such as SQLite, libSQL, or the Cloudflare State.",
    },
  },
})
