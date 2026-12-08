import { createOperationRegistry, runOperation } from "@vite-hub/internal/operations"
import { ViteHubError } from "@vite-hub/runtime"
import { afterEach, expect, it, vi } from "vitest"
import { z } from "zod"

import { documents, singleton } from "../src/collections.ts"
import { defineContent } from "../src/index.ts"
import { contentOperations } from "../src/operations.ts"
import { historyWorkspace } from "./history-workspace.ts"

const cleanup: Array<() => Promise<void> | void> = []

afterEach(async () => {
  vi.unstubAllGlobals()
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

it("passes the invoking Actor unchanged to the Content policy", async () => {
  const actor = { id: "editor", meta: { team: "docs" } }
  const editors = new WeakSet<object>([actor])
  const workspace = await historyWorkspace(cleanup)
  const content = defineContent({
    authorize: ({ actor }) => actor !== undefined && editors.has(actor),
    workspace,
    collections: { posts: documents({ path: "posts/*.md", fields: { title: z.string() } }) },
    logger: false,
  })
  cleanup.push(() => content.dispose())
  vi.stubGlobal(Symbol.for("vitehub.content.module"), async () => ({ default: content }))

  const registry = createOperationRegistry([{ operations: contentOperations }])
  const result = await runOperation(registry, "content.collections", {}, {
    access: { mode: "agent", sections: "all" }, actor, surface: "agent", user: null,
  })
  expect(result).toMatchObject({ ok: true, value: { collections: [{ name: "posts" }] } })
})

it.each([[undefined, 409], [412, 412]])("reports a custom Store conflict with status %s as %s", async (status, expected) => {
  const conflict = new ViteHubError("WORKSPACE_CONFLICT", "Another publish moved the head.")
  if (status !== undefined) Object.assign(conflict, { status })
  const workspace = await historyWorkspace(cleanup, {
    wrap(store) {
      const history = store.history!
      const commit = history.commit.bind(history)
      history.commit = async (input) => {
        if (input.ref === "published") throw conflict
        return await commit(input)
      }
    },
  })
  const content = defineContent({
    workspace,
    collections: { posts: documents({ path: "posts/*.md", fields: { title: z.string() } }) },
    logger: false,
  })
  cleanup.push(() => content.dispose())
  const { digest } = await content.collection("posts").save("hello", { data: { title: "Hello" }, body: "Hello" })
  vi.stubGlobal(Symbol.for("vitehub.content.module"), async () => ({ default: content }))

  const registry = createOperationRegistry([{ operations: contentOperations }])
  const result = await runOperation(registry, "content.publish", { expect: [{ collection: "posts", id: "hello", digest }] }, {
    access: { mode: "local", sections: "all" }, development: true, surface: "cli", user: null,
  })
  expect(result).toMatchObject({ ok: false, code: "WORKSPACE_CONFLICT", status: expected })
})

it("reads the schema of a collection only with draft read access", async () => {
  const workspace = await historyWorkspace(cleanup)
  const content = defineContent({ workspace, authorize: () => false, collections: { posts: documents({ path: "posts/*.md", url: "/blog/:id", fields: { title: z.string().describe("The headline") } }) }, logger: false })
  cleanup.push(() => content.dispose())
  Reflect.set(globalThis, Symbol.for("vitehub.content.module"), async () => ({ default: content }))
  cleanup.push(() => { Reflect.deleteProperty(globalThis, Symbol.for("vitehub.content.module")) })
  const registry = createOperationRegistry([{ operations: contentOperations }])
  const context = { access: { mode: "local", sections: "all" }, development: true, surface: "cli", user: null } as const

  await expect(runOperation(registry, "content.schema", { collection: "posts" }, context)).resolves.toMatchObject({
    ok: true,
    value: { name: "posts", url: "/blog/:id", fields: [{ name: "title", type: "string", required: true, description: "The headline" }] },
  })
  await expect(runOperation(registry, "content.schema", { collection: "posts" }, { ...context, access: { mode: "user", sections: "all" }, development: false })).resolves.toMatchObject({ ok: false, status: 403 })
})

it("requires draft read access to the singleton document before returning its schema", async () => {
  let canReadDocument = false
  const content = defineContent({
    workspace: await historyWorkspace(cleanup),
    authorize: ({ action, id }) => action === "read-draft" && (id === undefined || (id === "settings" && canReadDocument)),
    collections: { settings: singleton({ path: "settings.json", fields: { title: z.string() } }) },
    logger: false,
  })
  cleanup.push(() => content.dispose())
  Reflect.set(globalThis, Symbol.for("vitehub.content.module"), async () => ({ default: content }))
  cleanup.push(() => { Reflect.deleteProperty(globalThis, Symbol.for("vitehub.content.module")) })
  const registry = createOperationRegistry([{ operations: contentOperations }])
  const context = { access: { mode: "user", sections: "all" }, development: false, surface: "mcp", user: null } as const

  await expect(runOperation(registry, "content.schema", { collection: "settings" }, context)).resolves.toMatchObject({ ok: false, code: "CONTENT_FORBIDDEN", status: 403 })
  canReadDocument = true
  await expect(runOperation(registry, "content.schema", { collection: "settings" }, context)).resolves.toMatchObject({ ok: true, value: { name: "settings", kind: "singleton" } })
})
