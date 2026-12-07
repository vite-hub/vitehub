import { eq } from "drizzle-orm"
import { authSqliteSchema } from "vite-hub/auth/schema"
import { useDatabase } from "vite-hub/database"

import { effectiveProjectIds } from "../utils/console.ts"
import { consoleOperationOwner } from "./keys.ts"
import { ConsoleOperationProblem } from "./context.ts"

import type { ConsoleOperationGroup } from "./context.ts"

const { user: authUser } = authSqliteSchema

export const accountHandlers: ConsoleOperationGroup<"account"> = {
  "account.whoami": async (_input, { identity, member }) => {
    const caller = await member()
    const { roles, team, user } = caller
    return { projectIds: effectiveProjectIds(caller), roles, team: { id: team.id, name: team.name }, user, ...("key" in identity ? { key: { accountWide: identity.key.accountWide, expiresAt: identity.key.expiresAt, id: identity.key.keyId } } : {}) }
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
