import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { glob as tinyglobby } from "tinyglobby"
import { afterEach, describe, expect, it, vi } from "vitest"

import { useSource } from "../../src/core/registry.ts"
import { glob } from "../../src/index.ts"

vi.mock("tinyglobby", () => ({
  glob: vi.fn(async () => ["docs/README.md"]),
}))

const tempDirs: string[] = []

async function createFixture(
  files: Record<string, string> = {},
  options: { include?: string, keyCache?: boolean } = {},
) {
  const root = await mkdtemp(join(tmpdir(), "vitehub-source-glob-cache-"))
  tempDirs.push(root)
  for (const [path, content] of Object.entries(files)) {
    const target = join(root, path)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, content)
  }
  const docs = glob({
    include: options.include ?? "**/*.md",
    ...(options.keyCache === undefined ? {} : { keyCache: options.keyCache }),
  })
  return { ctx: { rootDir: root }, docs, root }
}

function mockGlobResults(...results: string[][]) {
  const mocked = vi.mocked(tinyglobby)
  for (const keys of results) mocked.mockResolvedValueOnce(keys)
}

async function expectReadableItem(docs: ReturnType<typeof glob>, ctx: { rootDir: string }, key: string) {
  await expect(docs.getItem(key, ctx)).resolves.toMatchObject({ key })
  await expect(docs.getMeta?.(key, ctx)).resolves.toMatchObject({ digest: expect.any(String) })
}

afterEach(async () => {
  vi.clearAllMocks()
  await Promise.all(tempDirs.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

describe("@vite-hub/source glob source cache", () => {
  it("keeps public key mutations separate from cached membership", async () => {
    const { ctx, docs } = await createFixture({ "docs/README.md": "# Docs\n" })

    const keys = await docs.getKeys(ctx)
    keys.splice(0, 1, "missing.md")
    await expect(docs.getKeys(ctx)).resolves.toEqual(["docs/README.md"])
    await expectReadableItem(docs, ctx, "docs/README.md")
    await expect(docs.getItem("missing.md", ctx)).rejects.toThrow('glob could not find "missing.md"')

    const reader = useSource(docs, ctx)
    const [, readerKeys = []] = await reader.keys()
    readerKeys.splice(0, 1, "missing.md")
    await expect(reader.keys()).resolves.toEqual([undefined, ["docs/README.md"]])
    await expect(reader.exists("docs/README.md")).resolves.toEqual([undefined, true])
    await expect(reader.exists("missing.md")).resolves.toEqual([undefined, false])
    await expect(reader.get("docs/README.md")).resolves.toMatchObject([undefined, { key: "docs/README.md" }])
    await expect(reader.meta("docs/README.md")).resolves.toMatchObject([undefined, { digest: expect.any(String) }])
    expect(tinyglobby).toHaveBeenCalledTimes(2)
  })

  it("reuses a prepared glob listing for item reads and metadata", async () => {
    const { ctx, docs } = await createFixture({ "docs/README.md": "# Docs\n" })

    await docs.prepare?.(ctx)
    await expect(docs.getKeys(ctx)).resolves.toEqual(["docs/README.md"])
    await expectReadableItem(docs, ctx, "docs/README.md")

    expect(tinyglobby).toHaveBeenCalledTimes(1)
  })

  it("can refresh glob keys on each read", async () => {
    const { ctx, docs } = await createFixture({ "docs/README.md": "# Docs\n" }, { keyCache: false })
    mockGlobResults(["docs/README.md"], ["docs/README.md", "docs/guide.md"])

    await expect(docs.getKeys(ctx)).resolves.toEqual(["docs/README.md"])
    await expect(docs.getKeys(ctx)).resolves.toEqual(["docs/guide.md", "docs/README.md"])
    expect(tinyglobby).toHaveBeenCalledTimes(2)
  })

  it("evicts rejected glob listings from the key cache", async () => {
    const { ctx, docs, root } = await createFixture()
    await mkdir(join(root, "docs"), { recursive: true })
    vi.mocked(tinyglobby)
      .mockRejectedValueOnce(new Error("transient failure"))
      .mockResolvedValueOnce(["docs/README.md"])

    await expect(docs.getKeys(ctx)).rejects.toThrow("transient failure")
    await expect(docs.getKeys(ctx)).resolves.toEqual(["docs/README.md"])
    expect(tinyglobby).toHaveBeenCalledTimes(2)
  })

  it("shares one in-flight glob listing across concurrent key reads", async () => {
    const { ctx, docs, root } = await createFixture()
    await mkdir(join(root, "docs"), { recursive: true })
    mockGlobResults(["docs/README.md"])

    await expect(Promise.all([docs.getKeys(ctx), docs.getKeys(ctx)])).resolves.toEqual([
      ["docs/README.md"],
      ["docs/README.md"],
    ])
    expect(tinyglobby).toHaveBeenCalledTimes(1)
  })

  it("keeps concurrent listings separate for different contexts at the same root", async () => {
    const { docs, root } = await createFixture()
    function pendingListing() {
      let resolve!: (keys: string[]) => void
      const promise = new Promise<string[]>((done) => { resolve = done })
      return { promise, resolve }
    }
    const listings = [pendingListing(), pendingListing()]
    vi.mocked(tinyglobby)
      .mockImplementationOnce(() => listings[0]!.promise)
      .mockImplementationOnce(() => listings[1]!.promise)
    const contexts = [{ rootDir: root }, { rootDir: root }]
    const pending = contexts.map(ctx => docs.getKeys(ctx))

    await vi.waitFor(() => expect(tinyglobby).toHaveBeenCalledTimes(2))
    listings[1]!.resolve(["second.md"])
    listings[0]!.resolve(["first.md"])
    const results = await Promise.all(pending)
    expect(results.map(keys => keys[0]).sort()).toEqual(["first.md", "second.md"])
    await expect(Promise.all(contexts.map(ctx => docs.getKeys(ctx)))).resolves.toEqual(results)
    expect(tinyglobby).toHaveBeenCalledTimes(2)
  })

  it("reprepares only the selected context", async () => {
    const { docs, root } = await createFixture()
    mockGlobResults(["first.md"], ["second.md"], ["refreshed.md"])
    const first = { rootDir: root }
    const second = { rootDir: root }

    await docs.prepare?.(first)
    await docs.prepare?.(second)
    await docs.prepare?.(first)

    await expect(docs.getKeys(first)).resolves.toEqual(["refreshed.md"])
    await expect(docs.getKeys(second)).resolves.toEqual(["second.md"])
    expect(tinyglobby).toHaveBeenCalledTimes(3)
  })

  it.each([true, false])("drops removed keys after refreshing with keyCache=%s", async (keyCache) => {
    const { ctx, docs } = await createFixture({ "old.md": "# Old\n", "new.md": "# New\n" }, { include: "*.md", keyCache })
    mockGlobResults(["old.md"], ["new.md"], ...(keyCache ? [] : [["new.md"], ["new.md"]]))

    await docs.prepare?.(ctx)
    await expect(docs.getItem("old.md", ctx)).resolves.toMatchObject({ key: "old.md" })
    if (keyCache) await docs.prepare?.(ctx)
    else await docs.getKeys(ctx)

    await expectReadableItem(docs, ctx, "new.md")
    await expect(docs.getItem("old.md", ctx)).rejects.toThrow('glob could not find "old.md"')
    await expect(docs.getMeta?.("old.md", ctx)).rejects.toThrow('glob could not find "old.md"')
  })

  it("reuses live glob listings for item reads and refreshes missing keys", async () => {
    const { ctx, docs } = await createFixture({ "docs/README.md": "# Docs\n", "docs/guide.md": "# Guide\n" }, { keyCache: false })
    mockGlobResults(["docs/README.md"], ["docs/README.md", "docs/guide.md"])

    await expect(docs.getKeys(ctx)).resolves.toEqual(["docs/README.md"])
    await expectReadableItem(docs, ctx, "docs/README.md")
    expect(tinyglobby).toHaveBeenCalledTimes(1)

    await expect(docs.getItem("docs/guide.md", ctx)).resolves.toMatchObject({ key: "docs/guide.md" })
    expect(tinyglobby).toHaveBeenCalledTimes(2)
  })
})
