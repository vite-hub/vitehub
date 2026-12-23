import { afterEach, expect, it, vi } from "vitest"

import { github } from "../../src/index.ts"

function metadataReader(maxAge?: number) {
  const source = github({ auth: false, cache: { maxAge }, ref: "main", repo: "acme/app" })
  return () => source.getMeta?.("README.md", { rootDir: process.cwd() })
}

function metadata(sha: string) {
  return Response.json({ sha, type: "file" })
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it("expires GitHub metadata after one second by default", async () => {
  vi.useFakeTimers()
  const fetch = vi.fn().mockResolvedValueOnce(metadata("first")).mockResolvedValueOnce(metadata("second"))
  vi.stubGlobal("fetch", fetch)
  const read = metadataReader()
  await expect(read()).resolves.toMatchObject({ sha: "first" })
  vi.advanceTimersByTime(999)
  await expect(read()).resolves.toMatchObject({ sha: "first" })
  vi.advanceTimersByTime(2)
  await expect(read()).resolves.toMatchObject({ sha: "second" })
})

it.each([0, -1])("shares only pending GitHub reads when maxAge is %i", async (maxAge) => {
  const fetch = vi.fn(async () => metadata("file"))
  vi.stubGlobal("fetch", fetch)
  const read = metadataReader(maxAge)
  await Promise.all([read(), read()])
  expect(fetch).toHaveBeenCalledTimes(1)
  await read()
  expect(fetch).toHaveBeenCalledTimes(2)
})

it("retries missing and malformed GitHub metadata", async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(Response.json({ type: "file" }))
    .mockResolvedValueOnce(metadata("found"))
  vi.stubGlobal("fetch", fetch)
  const read = metadataReader(60)
  await expect(read()).resolves.toBeUndefined()
  await expect(read()).rejects.toThrow("malformed")
  await expect(read()).resolves.toMatchObject({ sha: "found" })
})

it("ignores late GitHub results after a timeout and a successful retry", async () => {
  vi.useFakeTimers()
  let start!: () => void
  const started = new Promise<void>((resolve) => { start = resolve })
  let finish!: (response: Response) => void
  const fetch = vi.fn().mockImplementationOnce(() => new Promise<Response>((resolve) => {
    finish = resolve
    start()
  })).mockResolvedValueOnce(metadata("fresh"))
  vi.stubGlobal("fetch", fetch)
  const read = metadataReader(60)
  const timedOut = expect(read()).rejects.toMatchObject({
    name: "TimeoutError",
    message: "[ocache] Resolver timed out after 30s.",
  })
  await started
  await vi.advanceTimersByTimeAsync(30_000)
  await timedOut
  await expect(read()).resolves.toMatchObject({ sha: "fresh" })
  finish(metadata("old"))
  await vi.advanceTimersByTimeAsync(1)
  await expect(read()).resolves.toMatchObject({ sha: "fresh" })
})
