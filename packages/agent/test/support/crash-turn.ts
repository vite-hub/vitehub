import { appendFileSync } from "node:fs"
import { join } from "node:path"
import { installAgentRegistry } from "#vitehub/agent/registry"
import { defineAgent } from "../../src/index.ts"
import { runAgentInline } from "../../src/internal/agent-run.ts"
import { sendAgentTurn } from "../../src/internal/turn-queue.ts"
import { agentInvocationId, defineAgentInvocations } from "../../src/invocations.ts"
import { createLibsqlAgentInvocationStore } from "../../src/invocations/sqlite.ts"
import { runQueuedAgentTurn } from "../../src/runtime/turn-queue.ts"
import { runAgentWorkflowDefinition } from "../../src/runtime/workflow.ts"

const [, , directory, driver, phase] = process.argv
if (!directory || !phase || (driver !== "vercel" && driver !== "netlify" && driver !== "openworkflow" && driver !== "cloudflare")) throw new Error("Missing test parameters")
const store = createLibsqlAgentInvocationStore({ url: `file:${join(directory, "journal.sqlite")}` })
const invocations = defineAgentInvocations({ store: {
  ...store,
  claim: (id, token, _lease, options) => store.claim(id, token, 100, options),
} })
const name = "crash-test"
const id = "turn"
const agent = defineAgent({
  name,
  invocations,
  driver: { run() {
    appendFileSync(join(directory, "effects"), "called\n")
    if (phase === "running") process.kill(process.pid, "SIGKILL")
    return "done"
  } },
})
const payload = { input: { prompt: "hello" }, journalAgentName: name }
if (driver === "vercel" || driver === "netlify") {
  installAgentRegistry({ default: { [name]: async () => ({ default: agent }) }, metadata: {} })
  await sendAgentTurn(async message => {
    if (!message.expiresRunId) await runQueuedAgentTurn({ attempts: phase === "restart" ? 2 : 1, payload: message })
    return [undefined]
  }, { agent: name, id, name, payload, ...(driver === "netlify" ? { host: driver } : {}) }, await agentInvocationId(id, name))
} else {
  try {
    await runAgentWorkflowDefinition(agent, { driver, id, name, payload }, runAgentInline)
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "AGENT_INVOCATION_DRIVER_INTERRUPTED")) throw error
  }
}
if (phase === "completed") process.kill(process.pid, "SIGKILL")
console.log((await invocations.getByRunId(id, name))?.status)
