import { afterEach, expect, it, vi } from "vitest"

import { consoleStateKey } from "../src/console/internal.ts"
import { installConsoleAccess } from "../src/console/runtime/server/access.ts"
import { installConsoleDocuments } from "../src/console/runtime/server/documents.ts"
import { installConsoleSections } from "../src/console/runtime/server/sections.ts"
import { installViteHubConsoleOperations } from "./support/console-operations.ts"
import { operationResultOf } from "./support/operation-rpc.ts"

afterEach(() => {
  for (const key of [consoleStateKey, Symbol.for("vitehub.console.access")]) {
    Reflect.deleteProperty(globalThis, key)
  }
})

it.each([undefined, null, { collection: "posts" }])("preserves an optional document operation body of %s", async (body) => {
  installConsoleAccess({ mode: "open", authorize: () => true })
  installConsoleSections("/app", ["content"])
  const overview = vi.fn(() => ({ total: 0 }))
  const unused = () => { throw new Error("unused") }
  installConsoleDocuments("/app", {
    content: {
      load: async () => ({}),
      actions: () => ({
        collections: () => [],
        mediaAccess: () => ({ manage: false, read: false, write: false }),
        get: unused,
        list: unused,
        overview,
        preview: unused,
        publish: unused,
        raw: unused,
        references: unused,
        remove: unused,
        rename: unused,
        resolve: unused,
        restore: unused,
        revisions: unused,
        save: unused,
        schedule: unused,
        search: unused,
        session: unused,
        sessions: unused,
        purge: unused,
        trash: unused,
        unschedule: unused,
      }),
    },
  })
  const input = { action: "overview", section: "content", ...(body === undefined ? {} : { body }) }
  const registry = await installViteHubConsoleOperations()
  const result = operationResultOf(await registry.call("documents.action", input, {
    app: { access: { mode: "agent", sections: "all" }, user: { id: "viewer" } }, caller: "agent",
  }))

  expect(result).toEqual({ ok: true, value: { total: 0 } })
  expect(overview).toHaveBeenCalledWith(body, { user: { id: "viewer" } })
})
