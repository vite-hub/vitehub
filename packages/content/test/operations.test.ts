import { createOperationRegistry, runOperation } from "@vite-hub/internal/operations"
import { ViteHubError } from "@vite-hub/runtime"
import { afterEach, expect, it, vi } from "vitest"
import { z } from "zod"

import { documents } from "../src/collections.ts"
import { defineContent } from "../src/index.ts"
import { contentOperations } from "../src/operations.ts"
import { historyWorkspace } from "./history-workspace.ts"

const cleanup: Array<() => Promise<void> | void> = []

afterEach(async () => {
  vi.unstubAllGlobals()
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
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
