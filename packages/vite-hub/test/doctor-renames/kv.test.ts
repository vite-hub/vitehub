import { describe, expect, it, vi } from "vitest"
import { runRuleFixture } from "vite-doctor/testkit"

import { noRemovedApis } from "../../src/doctor/rules/integrations.ts"
import { codes, doctorTestTimeout, lines } from "../doctor-helpers.ts"

vi.setConfig({ testTimeout: doctorTestTimeout })

describe("vitehub/no-removed-apis: kv", () => {
  it("reports number durations of the KV rename table", async () => {
    const files = {
      "server/api/a.ts": lines(
        "import { kv } from \"vite-hub/kv\"",
        "export const count = () => kv.increment(\"hits\", 60)",
        "export const fine = () => kv.increment(\"hits\", { by: 2, ttl: \"1m\" })",
        "export const hold = () => kv.lock(\"job\", { ttl: 30, wait: 5 }).run(() => 1)",
      ),
    }
    expect(await codes(noRemovedApis, files)).toEqual(Array(3).fill("VHUB0033"))
    const text = JSON.stringify((await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })).diagnostics)
    expect(text).toContain("Write `{ ttl: \\\"1m\\\" }` instead of `60`")
    expect(text).toContain("Write `\\\"30s\\\"` instead of `30`")
  })

  it("reports the KV set durations, the list keys field, and the removed get types", async () => {
    const files = {
      "server/api/a.ts": lines(
        "import { kv } from \"vite-hub/kv\"",
        "export const save = () => kv.set(\"a\", 1, { ttl: 60 })",
        "export const many = () => kv.setMany([{ key: \"a\", value: 1 }], { ttl: 60 })",
        "export const fine = () => kv.set(\"a\", 1, { ttl: \"1m\" })",
        "export const keys = async () => {",
        "  const [error, page] = await kv.list({ prefix: \"a\" })",
        "  return page?.keys",
        "}",
      ),
    }
    expect(await codes(noRemovedApis, files)).toEqual(Array(3).fill("VHUB0033"))
    const text = JSON.stringify((await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })).diagnostics)
    expect(text).toContain("Write `\\\"1m\\\"` instead of `60`")
    expect(text).toContain("page.items.map(item => item.key)")
  })
})
