import { describe, expect, it } from "vitest"

import { ada, backend, grace } from "./auth-framework.ts"
import { reactServer } from "./auth-react.tsx"
import { svelteServer } from "./auth-svelte.ts"
import { vueServer } from "./auth-vue.ts"

import type { AuthServerFramework } from "./auth-framework.ts"

describe.each<AuthServerFramework>([vueServer, reactServer, svelteServer])("Auth hooks on the server in $name", (framework) => {
  it("renders each request with its own session, and keeps none for the next", async () => {
    const { options, state } = backend(ada)
    const client = framework.createClient(options)

    const pages = await Promise.all([
      framework.render({ client, session: ada }),
      framework.render({ client, session: grace }),
      framework.render({ client, session: null }),
    ])

    expect(pages).toEqual(["Ada can edit", "Grace denied:not-author", "signed out denied:signed-out"])
    expect(await framework.render({ client })).toBe("pending")
    expect(state.reads).toBe(0)
  })
})
