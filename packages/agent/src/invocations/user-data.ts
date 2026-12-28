/**
 * Registers the Agent Invocation records of an Auth user with Auth account deletion (`deleteAccount`).
 * Deletion goes to the app-wide journal and to the journal of each registered Agent, each journal once.
 * A record belongs to a user through its `authUserId`. Records without it stay.
 * The server loads this module at startup, so the Agent runtime loads only when an account is deleted.
 */
import { registerViteHubUserData } from "@vite-hub/internal/runtime/user-data"
import type { AgentInvocations } from "../invocations.ts"
import type { AgentRegistry } from "../types.ts"

export function registerAgentUserData(app: unknown, registry: AgentRegistry): void {
  registerViteHubUserData(app, {
    owner: "agent",
    tables: ["vitehub_agent_invocations"],
    async delete(userId) {
      const [{ resolveRegistryModule }, { resolveFallbackAgentInvocations }] = await Promise.all([
        import("../invocation/runtime-context.ts"),
        import("./app.ts"),
      ])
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
