import { describe, expect, it } from "vitest"

import { generationSidecars } from "./fs-sidecars.ts"
import { fsDriver } from "./support/storage.ts"

describe("fs Blob path aliases", () => {
  it.each(["./notes/hello.txt", "notes//hello.txt", "drafts/../notes/hello.txt"])("shares metadata for %s and its canonical path", async (alias) => {
    const { base, driver } = await fsDriver("vitehub-blob-alias-")
    const metadata = { contentType: "text/markdown", metadata: { owner: "docs" } }

    await driver.put(alias, "hello", metadata)

    await expect(driver.head("notes/hello.txt")).resolves.toMatchObject(metadata)
    expect((await driver.get("notes/hello.txt"))?.type).toBe("text/markdown")
    await expect(driver.list()).resolves.toMatchObject({ items: [{ pathname: "notes/hello.txt", ...metadata }] })

    const oldMetadata = await generationSidecars(base)
    await driver.put("notes/hello.txt", "changed", { contentType: "text/plain", metadata: { owner: "updated" } })
    await expect(driver.head(alias)).resolves.toMatchObject({ contentType: "text/plain", metadata: { owner: "updated" } })
    expect((await driver.get(alias))?.type).toBe("text/plain")

    await driver.delete(alias)
    await expect(driver.head("notes/hello.txt")).resolves.toBeNull()
    await expect(generationSidecars(base)).resolves.toEqual(oldMetadata)
  })
})
