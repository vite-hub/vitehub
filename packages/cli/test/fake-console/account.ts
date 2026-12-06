import { ok } from "./context.ts"

import type { FakeGroup } from "./context.ts"

export function fakeAccount(): FakeGroup {
  return {
    handlers: {
      "account.whoami": ({ options, role, team }) => ok({ key: { accountWide: options.accountWide === true, expiresAt: 0, id: "key-1" }, projectIds: null, roles: [team.id === "t1" ? role : "member"], team, user: { email: "", id: "u1", name: "Ada" } }),
    },
    state: {},
  }
}
