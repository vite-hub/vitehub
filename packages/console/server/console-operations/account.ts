import type { ConsoleOperationGroup } from "./context.ts"

export const accountHandlers: ConsoleOperationGroup<"account"> = {
  "account.whoami": async (_input, { identity, member }) => {
    const { projectIds, roles, team, user } = await member()
    return { projectIds: projectIds ?? null, roles, team: { id: team.id, name: team.name }, user, ...("key" in identity ? { key: { accountWide: identity.key.accountWide, expiresAt: identity.key.expiresAt, id: identity.key.keyId } } : {}) }
  },
}
