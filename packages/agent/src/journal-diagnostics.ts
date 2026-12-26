import { withFix } from "@vite-hub/internal/diagnostics"
import { defineDiagnostics } from "./lazy-diagnostics.ts"
import { agentDiagnosticOptions } from "./agent-diagnostic-options.ts"

export const journalDiagnostics = /*#__PURE__*/ defineDiagnostics({
  ...agentDiagnosticOptions,
  codes: {
    AGENT_INVOCATIONS_TABLE_PREFIX_INVALID: {
      why: "--table-prefix must be alphanumeric.",
      fix: "Pass `--table-prefix` with letters, digits, and underscores only, such as `vitehub_agent_`.",
    },
    AGENT_R0622: withFix("Pass a non-empty invocation ID string."),
    AGENT_R1040: {
      why: ({ provider, known }: { provider: unknown, known?: boolean }) => known
        ? `[vitehub] The session file is not a provider runtime event log.`
        : `[vitehub] Unknown session provider ${JSON.stringify(provider)}. Use a harness id such as "codex", "claude-code", "gemini", or "opencode".`,
      fix: 'Pass a log written by a Driver with sessionLog, or a native Codex or Claude Code session file with "codex" or "claude-code".',
    },
    AGENT_R1041: {
      why: "[vitehub] importAgentSession() needs agentName and runId.",
      fix: "Pass non-empty agentName and runId strings in the import options.",
    },
    AGENT_R1042: {
      why: "[vitehub] importAgentSession() replaces an earlier import, and this store cannot delete records.",
      fix: "Use an Agent Invocation store that implements delete(), or choose a different runId for the import.",
    },
    AGENT_R1043: {
      why: ({ id }: { id: string }) => `[vitehub] importAgentSession() cannot replace Invocation ${id}: it is still pending or running.`,
      fix: "Wait for the existing Invocation to finish, or choose a different runId for the import.",
    },
    AGENT_SESSION_LOG_MULTIPLE_SESSIONS: {
      why: "[vitehub] A provider runtime event log must contain one session per file.",
      fix: "Set sessionLog to a fresh path for each provider session. If sessions were appended to one file, import one session's meta line and events at a time.",
    },
  },
})
