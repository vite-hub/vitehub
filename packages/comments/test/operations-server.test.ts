import { expect, it } from "vitest"
import { createAuthUsers } from "../src/operations-core/server.ts"

it("matches Auth mention suggestions without case sensitivity", async () => {
  const users = createAuthUsers(() => ({
    $context: Promise.resolve({ internalAdapter: {
      async listUsers(_limit: number, _offset: number, _sort: unknown, filters: unknown[]) {
        const candidates = [{ id: "ana", name: "Ana", email: "private@example.test" }, { id: "fp", name: "F. P. Silva" }]
        return candidates.filter(({ name }) => filters.some((entry, index) => {
          const filter = entry as { value: string, mode?: string, connector?: string }
          return (index === 0 || filter.connector === "OR") && (filter.mode === "insensitive" ? name.toLowerCase() : name).includes(filter.value)
        }))
      },
    } }),
  }))
  expect(await users.search("fp", 10)).toEqual([{ id: "fp", name: "F. P. Silva" }])
  expect(await users.search("an", 10)).toEqual([{ id: "ana", name: "Ana", email: "private@example.test" }])
})
