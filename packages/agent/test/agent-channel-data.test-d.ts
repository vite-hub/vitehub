import { expectTypeOf } from "vitest"

import { defineAgent } from "../src/index.ts"
import { gmail } from "@vite-hub/channels/adapters"

const channels = { gmail: gmail() }

defineAgent({
  channels,
  driver: { run: () => "ok" },
  intercept: ({ data }) => {
    expectTypeOf(data).toEqualTypeOf<unknown>()
    return undefined
  },
})

defineAgent({
  channels,
  driver: { run: () => "ok" },
  intercept: ({ data }) => {
    expectTypeOf(data).toEqualTypeOf<unknown>()
    return undefined
  },
  workspace: {},
})
