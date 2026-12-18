import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { it } from "vitest"

it("closes the change stream on disconnect after garbage collection", async () => {
  await promisify(execFile)(process.execPath, ["--expose-gc", "--input-type=module", "-e", `
    import assert from "node:assert/strict"
    import { setImmediate } from "node:timers/promises"
    import { defineContentChangesHandler } from "./src/changes.ts"

    let subscribed = false
    const stream = defineContentChangesHandler({
      collections: () => ["posts"],
      preview: { run: (_, read) => read(), active: () => false },
      onChange() {
        subscribed = true
        return () => { subscribed = false }
      },
    })
    const controller = new AbortController()
    const response = await stream.fetch(new Request("https://site.test/changes", { signal: controller.signal }))
    const reader = response.body.getReader()
    assert.equal((await reader.read()).done, false)
    for (let i = 0; i < 5; i++) {
      await setImmediate()
      globalThis.gc()
    }
    assert.equal(subscribed, true)
    controller.abort()
    assert.equal(subscribed, false)
    assert.equal((await reader.read()).done, true)
  `])
})
