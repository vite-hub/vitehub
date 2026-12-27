/*
 * Lightweight startup installer for app-wide Agent Invocations.
 *
 * Stores the raw Database store loader and app-wide journal options on `globalThis` using shared symbol keys so
 * generated Nitro startup plugins do not pull the Invocation journal runtime into cold-start bundles. Materialization
 * happens lazily in `./app.ts` when an Agent or Console actually resolves the app-wide journal.
 *
 * Does not construct stores, read environment variables, or import diagnostic or journal runtimes.
 */
import type { AgentInvocations, AgentInvocationStore } from "../invocations.ts"
import type { ChatStreamSql } from "../internal/chat-stream-sql.ts"
import type { AgentInvocationsDefault, DefaultAgentJournalLocation } from "./app.ts"
import type { DatabaseAgentInvocationStoreOptions } from "./database.ts"

type DeferredDatabaseAgentInvocationStore = Required<Omit<AgentInvocationStore, "open">> & Pick<AgentInvocationStore, "open">

export type DatabaseStoreModule = {
  createDatabaseAgentInvocationStore: (options?: DatabaseAgentInvocationStoreOptions) => DeferredDatabaseAgentInvocationStore
  databaseChatStreamSql?: (database?: string) => ChatStreamSql
}

export interface InstallAgentInvocationsOptions {
  database?: () => Promise<DatabaseStoreModule>
  default?: AgentInvocationsDefault
  journal?: DefaultAgentJournalLocation
}

export interface DefaultInvocationsEntry {
  invocations?: AgentInvocations
  key?: string
  options?: InstallAgentInvocationsOptions
}

export const databaseStoreLoaderKey: unique symbol = Symbol.for("vitehub.agent.invocations.database-store")
export const defaultInvocationsKey: unique symbol = Symbol.for("vitehub.agent.invocations.default")

type AgentInvocationsInstallRuntime = {
  [databaseStoreLoaderKey]?: () => Promise<DatabaseStoreModule>
  [defaultInvocationsKey]?: DefaultInvocationsEntry
}

function installRuntime(): AgentInvocationsInstallRuntime {
  // SAFETY: AgentInvocationsInstallRuntime adds only optional symbol-keyed state to the global object.
  return globalThis as AgentInvocationsInstallRuntime
}

/**
 * Generated server code calls this before Agents run, with the Console on or off.
 * `database` loads the Database store. `default` is the app-wide `agent.invocations` value.
 * With `journal`, an omitted `default` installs the default journal. Without `journal`, it installs none.
 */
export function installAgentInvocations(options: InstallAgentInvocationsOptions): void {
  const state = installRuntime()
  if (options.database) state[databaseStoreLoaderKey] = options.database
  else delete state[databaseStoreLoaderKey]
  const setting = options.default
  if (setting === false || (setting === undefined && !options.journal)) {
    delete state[defaultInvocationsKey]
    return
  }
  const existing = state[defaultInvocationsKey]
  state[defaultInvocationsKey] = {
    ...(existing?.invocations !== undefined ? { invocations: existing.invocations, key: existing.key } : {}),
    options,
  }
}
