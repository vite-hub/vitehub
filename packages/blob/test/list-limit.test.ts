import { describe, expect, it } from "vitest"

import { fsStorage as createFsStorage } from "./support/storage.ts"

async function fsStorage(pathnames = ["a.txt", "b.txt", "c.txt"]) {
  const { storage } = await createFsStorage("vitehub-blob-list-limit-", {})
  for (const pathname of pathnames) await storage.put(pathname, "x")
  return storage
}

describe("blob.list({ limit })", () => {
  it.each([-1, 1.5, Number.MAX_SAFE_INTEGER + 1, Number.NaN, Number.POSITIVE_INFINITY])("rejects limit %s with a 400 before it lists", async (limit) => {
    const storage = await fsStorage()
    expect((await storage.list({ limit }))[0]).toMatchObject({
      code: "BLOB_LIST_LIMIT_INVALID",
      data: { limit: String(limit) },
      status: 400,
    })
  })

  it("pages through every blob with a safe-integer limit", async () => {
    const storage = await fsStorage()
    const pathnames: string[] = []
    let cursor: string | null | undefined
    do {
      const [error, page] = await storage.list({ cursor, limit: 2 })
      expect(error).toBeUndefined()
      expect(page!.items.length).toBeLessThanOrEqual(2)
      pathnames.push(...page!.items.map(object => object.pathname))
      cursor = page!.cursor
    } while (cursor)
    expect(pathnames).toEqual(["a.txt", "b.txt", "c.txt"])
  })

  it("ends a folded zero-limit page when only folders remain", async () => {
    const storage = await fsStorage(["docs/reports/a.txt", "docs/reports/b.txt"])
    const options = { folded: true, prefix: "docs/" }
    const last = { cursor: null, folders: ["docs/reports/"], items: [] }
    expect(await storage.list({ ...options, limit: 0 })).toEqual([undefined, last])

    await storage.put("docs/index.txt", "index")
    const [error, probe] = await storage.list({ ...options, limit: 0 })
    expect(error).toBeUndefined()
    expect(probe).toEqual({ ...last, cursor: expect.any(String) })

    const [nextError, next] = await storage.list({ ...options, cursor: probe?.cursor, limit: 1 })
    expect(nextError).toBeUndefined()
    expect(next?.items.map(blob => blob.pathname)).toEqual(["docs/index.txt"])
    expect(next?.cursor).toBeTruthy()
    expect(await storage.list({ ...options, cursor: next?.cursor, limit: 0 })).toEqual([undefined, last])
  })

  it("keeps limit 0 as an empty page", async () => {
    const storage = await fsStorage()
    const [error, page] = await storage.list({ limit: 0 })
    expect(error).toBeUndefined()
    expect(page).toMatchObject({ folders: [], items: [] })
  })
})
