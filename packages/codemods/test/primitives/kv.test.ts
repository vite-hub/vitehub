import { describe, expect, it } from "vitest"

import { editAfter } from "../support/codemod.ts"
import { runPrimitives } from "./helpers.ts"

describe("primitives: kv", () => {
  it("rewrites the KV set durations and the list keys field", async () => {
    const run = await runPrimitives({
      "server/api/a.ts": [
        "import { kv } from \"vite-hub/kv\"",
        "export const save = () => kv.set(\"a\", 1, { ttl: 60 })",
        "export const claim = () => kv.setIfAbsent(\"a\", 1, { ttl: 90 })",
        "export const keys = async () => {",
        "  const [error, page] = await kv.list({ prefix: \"a\" })",
        "  return page?.keys",
        "}",
        "",
      ].join("\n"),
    })
    const after = editAfter(run, "server/api/a.ts")
    expect(after).toContain("kv.set(\"a\", 1, { ttl: \"1m\" })")
    expect(after).toContain("{ ttl: \"90s\" }")
    expect(run.result.followUps.map(followUp => followUp.message)).toEqual(["The result of `kv()` no longer has `keys`. Read `items`. Each item is `{ key, value?, metadata? }`, so pass `page.items.map(item => item.key)` where a list of key strings is needed, as in `kv.getMany()`."])
  })

  it("rewrites the number durations of the KV table", async () => {
    const run = await runPrimitives({
      "server/api/a.ts": [
        "import { kv } from \"vite-hub/kv\"",
        "export const count = () => kv.increment(\"hits\", 60)",
        "export const keep = () => kv.increment(\"hits\", { by: 2 })",
        "export const hold = () => kv.lock(\"job\", { ttl: 30, wait: 5 }).run(() => 1)",
        "",
      ].join("\n"),
    })
    const after = editAfter(run, "server/api/a.ts")
    expect(after).toContain("kv.increment(\"hits\", { ttl: \"1m\" })")
    expect(after).toContain("kv.increment(\"hits\", { by: 2 })")
    expect(after).toContain("{ ttl: \"30s\", wait: \"5s\" }")
  })
})
