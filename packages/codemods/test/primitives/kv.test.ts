import { describe, expect, it } from "vitest"

import { runCodemod } from "../../src/index.ts"

import { scratchApps } from "./helpers.ts"

const createApp = scratchApps("kv")

describe("primitives: kv", () => {
  it("rewrites the KV set durations and the list keys field", async () => {
    const cwd = await createApp({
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
    const run = await runCodemod("primitives", { cwd, dryRun: true })
    const after = run.result.edits.find(entry => entry.path === "server/api/a.ts")?.after
    expect(after).toContain("kv.set(\"a\", 1, { ttl: \"1m\" })")
    expect(after).toContain("{ ttl: \"90s\" }")
    expect(run.result.followUps.map(followUp => followUp.message)).toEqual(["The result of `kv()` no longer has `keys`. Read `items`. Each item is `{ key, value?, metadata? }`, so pass `page.items.map(item => item.key)` where a list of key strings is needed, as in `kv.getMany()`."])
  })

  it("rewrites the number durations of the KV table", async () => {
    const cwd = await createApp({
      "server/api/a.ts": [
        "import { kv } from \"vite-hub/kv\"",
        "export const count = () => kv.increment(\"hits\", 60)",
        "export const keep = () => kv.increment(\"hits\", { by: 2 })",
        "export const hold = () => kv.lock(\"job\", { ttl: 30, wait: 5 }).run(() => 1)",
        "",
      ].join("\n"),
    })
    const run = await runCodemod("primitives", { cwd, dryRun: true })
    const after = run.result.edits.find(entry => entry.path === "server/api/a.ts")?.after
    expect(after).toContain("kv.increment(\"hits\", { ttl: \"1m\" })")
    expect(after).toContain("kv.increment(\"hits\", { by: 2 })")
    expect(after).toContain("{ ttl: \"30s\", wait: \"5s\" }")
  })
})
