import fc from "fast-check"
import { expect, it } from "vitest"

import { hostileKey, propertyRuns } from "../../internal/test-utils/property.ts"
import { createConnectionsRuntime } from "../src/runtime.ts"
import { createStore, mailConnection } from "./helpers.ts"

const connectionName = fc.oneof(fc.constantFrom(...Object.getOwnPropertyNames(Object.prototype)), hostileKey)
  .filter(name => /^[a-z0-9_-]+$/i.test(name))

it("reads only the docs provided for the Connection (#6909)", async () => {
  const store = createStore()
  const definition = mailConnection()
  await fc.assert(fc.asyncProperty(connectionName, fc.boolean(), async (name, documented) => {
    const runtime = createConnectionsRuntime({
      definitions: { [name]: definition },
      docs: documented ? { [name]: async () => "Setup" } : {},
      store,
    })
    expect((await runtime.inspect(name)).docs).toBe(documented ? "Setup" : undefined)
  }), propertyRuns())
})
