import { azure } from "files-sdk/azure"
import { gcs } from "files-sdk/gcs"
import { memory } from "files-sdk/memory"
import { minio } from "files-sdk/minio"
import { r2 } from "files-sdk/r2"
import { s3 } from "files-sdk/s3"
import { describe, expect, it, vi } from "vitest"

import { createFilesSdkDriver } from "../src/drivers/files-sdk.ts"
import { createBlobStorage } from "../src/storage.ts"

const credentials = { accessKeyId: "test", secretAccessKey: "test" }

it.each([
  azure({ accountName: "example", accountKey: "dGVzdA==", container: "assets" }),
  gcs({ bucket: "assets", projectId: "test" }),
  minio({ ...credentials, bucket: "assets", endpoint: "http://localhost:9000" }),
  r2({ ...credentials, accountId: "test", bucket: "assets" }),
  s3({ bucket: "assets", credentials, region: "us-east-1" }),
])("uses a single native folder listing on $name", async (adapter) => {
  const list = vi.spyOn(adapter, "list").mockResolvedValue({ items: [], prefixes: ["docs/reports/"], cursor: "next" })
  const driver = createFilesSdkDriver({ bucket: "assets", driver: "s3" }, () => adapter)
  const page = await driver.list({ folded: true, limit: 1, prefix: "docs/" })
  expect(page).toEqual({ cursor: "next", folders: ["docs/reports/"], items: [] })
  expect(list).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ delimiter: "/", limit: 1, prefix: "docs/" }))
})

async function filesSdkStorage(keys: string[]) {
  const adapter = memory()
  const list = vi.spyOn(adapter, "list")
  const storage = createBlobStorage(createFilesSdkDriver({ bucket: "assets", driver: "s3" }, () => adapter), "default")
  for (const key of keys) expect((await storage.put(key, "x"))[0]).toBeUndefined()
  return { list, storage }
}

it.each([
  ["", "docs/"],
  ["doc", "docs/"],
  ["docs", "docs/"],
  ["docs/", "docs/reports/"],
  ["docs/re", "docs/reports/"],
])("returns the exact folder key for prefix %j", async (prefix, folder) => {
  const { storage } = await filesSdkStorage(["docs/reports/one.txt"])
  expect(await storage.list({ folded: true, prefix })).toEqual([undefined, { cursor: null, folders: [folder], items: [] }])
})

describe("files-sdk blob.list({ limit: 0 })", () => {
  it.each([false, true])("returns an empty page that keeps its place (folded: %s)", async (folded) => {
    const { list, storage } = await filesSdkStorage(["a.txt", "b.txt"])

    const [error, page] = await storage.list({ folded, limit: 0 })
    expect(error).toBeUndefined()
    expect(page).toMatchObject({ folders: [], items: [] })
    expect(page?.cursor).toBeTruthy()
    expect(list).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ limit: 1 }))

    const [firstError, first] = await storage.list({ folded, cursor: page?.cursor, limit: 1 })
    expect(firstError).toBeUndefined()
    expect(first?.items.map(blob => blob.pathname)).toEqual(["a.txt"])
    const [probeError, probe] = await storage.list({ folded, cursor: first?.cursor, limit: 0 })
    expect(probeError).toBeUndefined()
    expect(probe).toMatchObject({ items: [], cursor: first?.cursor })
    const [nextError, next] = await storage.list({ folded, cursor: probe?.cursor, limit: 1 })
    expect(nextError).toBeUndefined()
    expect(next).toMatchObject({ items: [{ pathname: "b.txt" }] })
  })

  it("ends a zero-limit listing of an empty store", async () => {
    const { storage } = await filesSdkStorage([])
    const [error, page] = await storage.list({ limit: 0 })
    expect(error).toBeUndefined()
    expect(page).toEqual({ cursor: null, folders: [], items: [] })
  })

  it("reports folders and holds the next blob of a folded listing", async () => {
    const { storage } = await filesSdkStorage(["docs/a.txt", "x.txt"])

    const [error, page] = await storage.list({ folded: true, limit: 0 })
    expect(error).toBeUndefined()
    expect(page).toMatchObject({ items: [], folders: ["docs/"] })

    const [nextError, next] = await storage.list({ cursor: page?.cursor, folded: true, limit: 1 })
    expect(nextError).toBeUndefined()
    expect(next?.items.map(blob => blob.pathname)).toEqual(["x.txt"])
  })

  it("ends a folded zero-limit listing that holds only folders", async () => {
    const { storage } = await filesSdkStorage(["docs/reports/b.txt"])
    const [error, page] = await storage.list({ folded: true, limit: 0, prefix: "docs/" })
    expect(error).toBeUndefined()
    expect(page).toEqual({ cursor: null, items: [], folders: ["docs/reports/"] })
  })
})
