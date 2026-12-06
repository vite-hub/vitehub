import { ok } from "./context.ts"

import type { FakeGroup } from "./context.ts"

export function fakeTeams(): FakeGroup {
  return {
    handlers: {
      "teams.list": ({ options, role }) => ok({ teams: [{ default: true, id: "t1", logo: null, name: "Acme", roles: [role], slug: "acme" }, ...(options.accountWide ? [{ default: false, id: "t2", logo: "https://example.com/logo.png", name: "Beta", roles: ["member"], slug: "beta" }] : [])] }),
    },
    state: {},
  }
}
