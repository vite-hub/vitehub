import { agentDiagnostics } from "../runtime-diagnostics.ts"

const maxTablePrefixLength = 25
export const defaultAgentJournalPostgresPrefix = "vitehub_default_agent_"

/**
 * The SQL names of the Postgres journal tables for one `tablePrefix`. It lives apart from the Drizzle tables, so the
 * store does not load `drizzle-orm/pg-core` in apps that use SQLite, libSQL, or D1.
 */
export function postgresAgentInvocationTableNames(tablePrefix = "vitehub_agent_"): { invocations: string, observations: string, steps: string } {
  const invocations = `${tablePrefix}invocations`
  if (tablePrefix.length > maxTablePrefixLength || !/^[a-z_][a-z0-9_]*$/.test(invocations)) {
    throw agentDiagnostics.AGENT_R0910({ message: `[vitehub] Postgres Agent Invocation tablePrefix must be lowercase letters, digits, and underscores, start with a letter or underscore, and have at most ${maxTablePrefixLength} characters.` })
  }
  return { invocations, observations: `${invocations}_observations`, steps: `${invocations}_steps` }
}
