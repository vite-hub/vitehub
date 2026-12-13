import { withFix } from "@vite-hub/internal/diagnostics"
import { defineDiagnostics } from "nostics"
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
  },
})
