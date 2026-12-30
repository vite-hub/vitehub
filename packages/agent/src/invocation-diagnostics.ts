import { withFix } from "@vite-hub/internal/diagnostics"
import { defineDiagnostics } from "./lazy-diagnostics.ts"
import { agentDocsBase } from "./agent-diagnostic-options.ts"

const incompatibleClient = withFix("Set useAgentInvocations({ baseURL }) to the Agent Invocations route of a ViteHub app that uses the same vite-hub version as the page, and reload the page after a deploy.")

export const invocationDiagnostics = /*#__PURE__*/ defineDiagnostics({
  docsBase: agentDocsBase,
  codes: {
    AGENT_R0609: incompatibleClient,
    AGENT_R0610: incompatibleClient,
    AGENT_R0611: incompatibleClient,
    AGENT_R0612: incompatibleClient,
    AGENT_R0613: incompatibleClient,
    AGENT_R0614: incompatibleClient,
    AGENT_R0615: incompatibleClient,
    AGENT_R0616: incompatibleClient,
    AGENT_R0617: withFix("Load the older Agent Invocations again. The request stopped before it finished."),
    // Named errors. Keep these codes in alphabetical order.
    AGENT_INVOCATION_CURSOR_REPEATED: {
      why: "[vitehub] Agent Invocation listing returned a repeated pagination cursor.",
      fix: "Make the `list()` method of the custom Invocations store return a new cursor for each page and no cursor on the last page.",
    },
    AGENT_INVOCATION_STEP_LOG_UNSUPPORTED: {
      why: "[vitehub] Agent Invocations `stepLog` needs a store that keeps steps, and this store has no `putStep()` and `getSteps()`.",
      fix: "Use the memory, libSQL, D1, or Database store, or add `putStep()` and `getSteps()` to the custom store. Remove `stepLog` to run without a step log.",
    },
    AGENT_TOOL_CALL_INTERRUPTED: {
      why: ({ name }: { name: string }) => `[vitehub] The call of tool "${name}" was interrupted before it returned a result, and ViteHub did not run it again. The call can have finished, and it can still be in progress.`,
      fix: "Check what the call did before you call the tool again with the same input. If a second run with the same input does no harm, set `replay: \"safe\"` on the tool, and a retry of the turn runs the call again.",
    },
    AGENT_WORKFLOW_CHILD_CHANGED: {
      why: "The child Agent or its input changed after this Workflow saved its checkpoint.",
      fix: "Restore the original step order, Agent and input or start a new Workflow run.",
    },
    AGENT_WORKFLOW_CHILD_UNNAMED: {
      why: "The Workflow cannot identify this child Agent on replay.",
      fix: "Name the Agent or pass a stable version to runAgentStep().",
    },
  },
})
