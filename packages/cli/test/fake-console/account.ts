import { ok } from "./context.ts"

import type { FakeGroup } from "./context.ts"

export function fakeAccount(): FakeGroup<{ name: string }> {
  const state = { name: "Ada" }
  return {
    handlers: {
      "account.whoami": ({ options, role, team }) => ok({ key: { accountWide: options.accountWide === true, expiresAt: 0, id: "key-1" }, projectIds: null, roles: [team.id === "t1" ? role : "member"], team, user: { email: "", id: "u1", name: state.name } }),
      "account.update": ({ body }) => {
        state.name = String(body.name).trim()
        return ok({ user: { email: "", id: "u1", name: state.name } })
      },
    },
    state,
  }
}
