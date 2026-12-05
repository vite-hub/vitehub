import { ok } from "./context.ts"

import type { FakeGroup } from "./context.ts"

export function fakeAccount(): FakeGroup {
  return {
    handlers: {
      "account.whoami": ({ role }) => ok({ key: { expiresAt: 0, id: "key-1" }, projectIds: null, roles: [role], team: { id: "t1", name: "Acme" }, user: { email: "", id: "u1", name: "Ada" } }),
    },
    state: {},
  }
}
