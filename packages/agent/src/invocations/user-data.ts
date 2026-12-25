/**
 * Registers the Agent Invocation records of an Auth user with Auth account deletion (`deleteAccount`).
 * Deletion goes to the app-wide journal and to the journal of each registered Agent, each journal once.
 * A record belongs to a user through its `authUserId`. Records without it stay.
 */
import { registerViteHubUserData } from "@vite-hub/internal/runtime/user-data"
import { resolveRegistryModule } from "../invocation/runtime-context.ts"
import { resolveFallbackAgentInvocations } from "./app.ts"
import type { AgentInvocations } from "../invocations.ts"
import type { AgentRegistry } from "../types.ts"

export function registerAgentUserData(app: unknown, registry: AgentRegistry): void {
  registerViteHubUserData(app, {
    owner: "agent",
    tables: ["vitehub_agent_invocations"],
    async delete(userId) {
      const journals = new Set<AgentInvocations>()
      const fallback = resolveFallbackAgentInvocations()
      if (fallback) journals.add(fallback)
      for (const load of Object.values(registry)) {
        const invocations = resolveRegistryModule(await load())?.invocations
        if (invocations) journals.add(invocations)
      }
      for (const journal of journals) await journal.deleteUser(userId)
    },
  })
}
