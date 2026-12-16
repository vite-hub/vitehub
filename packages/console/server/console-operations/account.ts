import { consoleOAuthScopes, consoleOperations } from "@vite-hub/internal/console-operations"
import { eq } from "drizzle-orm"
import { authSqliteSchema } from "vite-hub/auth/schema"
import { useDatabase } from "vite-hub/database"

import { effectiveProjectIds, effectiveProjectSections } from "../utils/console.ts"
import { consoleOperationOwner } from "./keys.ts"
import { ConsoleOperationProblem } from "./context.ts"

import type { ConsoleOperationGroup } from "./context.ts"

const { user: authUser } = authSqliteSchema

function scopeReport(held: readonly string[]) {
  const scopes = Object.keys(consoleOAuthScopes)
  return {
    granted: scopes.filter(scope => held.includes(scope)),
    missing: scopes.filter(scope => !held.includes(scope)).map(scope => ({
      scope,
      tools: consoleOperations.flatMap(operation => "oauthScope" in operation && operation.oauthScope === scope && operation.mcp && "tool" in operation.mcp ? [operation.mcp.tool] : []),
    })),
  }
}

export const accountHandlers: ConsoleOperationGroup<"account"> = {
  "account.whoami": async (_input, { identity, member, scopes }) => {
    const caller = await member()
    const { readOnly, roles, team, user } = caller
    return { projectIds: effectiveProjectIds(caller), ...effectiveProjectSections(caller), ...(readOnly ? { readOnly: true as const } : {}), roles, team: { id: team.id, name: team.name }, user, ...("key" in identity ? { key: { accountWide: identity.key.accountWide, expiresAt: identity.key.expiresAt, id: identity.key.keyId } } : {}), ...(scopes ? { scopes: scopeReport(scopes) } : {}) }
  },
  "account.update": async ({ name }, { identity }) => {
    const id = consoleOperationOwner(identity)
    const trimmed = name.replace(/\s+/g, " ").trim()
    if (!trimmed) throw new ConsoleOperationProblem(400, "CONSOLE_REQUEST_INVALID", "Enter a name.")
    const [updated] = await useDatabase("default").db.update(authUser).set({ name: trimmed, updatedAt: new Date() }).where(eq(authUser.id, id)).returning({ email: authUser.email, id: authUser.id, name: authUser.name })
    if (!updated) throw new ConsoleOperationProblem(404, "CONSOLE_ACCOUNT_NOT_FOUND", "There is no such account.")
    return { user: updated }
  },
}
