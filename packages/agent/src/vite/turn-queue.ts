/**
 * Build side of the Agent turn queue. It writes the Queue Definition that the Agent plugin contributes, so the Queue
 * build makes a consumer for it as for a file in `server/queues`.
 */
import { resolve } from "node:path"
import { writeFileIfChanged } from "@vite-hub/internal/definition-catalog"

import { agentTurnQueueName, agentTurnQueueRetryDelaySeconds, agentTurnQueueRetryLimit, agentTurnQueueVisibilityTimeoutSeconds } from "../internal/turn-queue.ts"

/** `queueModule` is the Queue root and `runtimeModule` is the Agent module that exports `runQueuedAgentTurn`. */
export async function contributeAgentTurnQueue(projectRoot: string, queueModule: string, runtimeModule: string, host?: "netlify") {
  const module = resolve(projectRoot, ".vitehub/agent/turn-queue.mjs")
  await writeFileIfChanged(module, [
    `import { defineQueue } from ${JSON.stringify(queueModule)}`,
    `import { runQueuedAgentTurn } from ${JSON.stringify(runtimeModule)}`,
    "",
    "export default defineQueue({",
    ...(host === "netlify" ? [] : [`  callbackOptions: { visibilityTimeoutSeconds: ${agentTurnQueueVisibilityTimeoutSeconds} },`]),
    `  retries: { backoff: "constant", delay: "${agentTurnQueueRetryDelaySeconds} seconds", limit: ${agentTurnQueueRetryLimit} },`,
    "  run: runQueuedAgentTurn,",
    "})",
    "",
  ].join("\n"))
  return [{ name: agentTurnQueueName, definition: { module }, reason: "Carries each Agent Workflow turn, so a new delivery continues or ends a turn whose function stopped." }]
}
