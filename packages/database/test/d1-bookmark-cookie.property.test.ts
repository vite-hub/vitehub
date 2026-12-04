import { installStandardContext } from "@vite-hub/runtime/internal/h3"
import { runWithActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { d1BookmarkCookieName, runWithDatabaseRequest, useD1Session } from "../src/runtime/d1-sessions.ts"

type Copy = { kind: "malformed" | "empty" | "valid" | "other", value: string }

const malformed = fc.constantFrom("%E0%A4%A", "%", "%zz", "%C0%80", "a%")
const bookmark = fc.string({ minLength: 1, maxLength: 12, unit: "binary" })

const copy: fc.Arbitrary<Copy> = fc.oneof(
  malformed.map(value => ({ kind: "malformed" as const, value })),
  fc.constant({ kind: "empty" as const, value: "" }),
  bookmark.map(value => ({ kind: "valid" as const, value })),
  fc.constantFrom("a", "b").map(value => ({ kind: "other" as const, value })),
)

async function constraintFor(copies: Copy[], binding: string) {
  const name = d1BookmarkCookieName(binding)
  const cookie = copies.map(item => item.kind === "other" ? `unrelated=${item.value}` : `${name}=${item.kind === "valid" ? encodeURIComponent(item.value) : item.value}`).join("; ")
  const event = { req: new Request("https://app.example/", { headers: cookie ? { cookie } : {} }), res: { headers: new Headers() } }
  installStandardContext(event)
  const seen: string[] = []
  const d1 = { withSession(constraint: string) { seen.push(constraint); return { getBookmark: () => null } } }
  await runWithActiveCloudflareEnv({}, () => runWithDatabaseRequest(event, () => useD1Session(binding, d1)))
  return seen[0]
}

describe("D1 bookmark cookie (#4670)", () => {
  it("uses the first copy of the cookie that decodes to text, and skips malformed and empty copies", async () => {
    await fc.assert(fc.asyncProperty(fc.array(copy, { maxLength: 6 }), fc.constantFrom("DB", "Analytics"), async (copies, binding) => {
      const firstValid = copies.find(item => item.kind === "valid")
      expect(await constraintFor(copies, binding)).toBe(firstValid ? firstValid.value : "first-unconstrained")
    }), propertyRuns())
  })
})
