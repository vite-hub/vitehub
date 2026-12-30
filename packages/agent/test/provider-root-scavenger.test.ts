import { expect, it, vi } from "vitest"
import { createProviderRootScavenger, waitForProviderOperation } from "../src/internal/provider-run-cleanup.ts"

it("shares only queued scans and retries after a failed scan", async () => {
  let fail!: (reason: Error) => void
  const blocked = new Promise<void>((_, reject) => { fail = reject })
  const scan = vi.fn(async () => {}).mockReturnValueOnce(blocked)
  const scavenge = createProviderRootScavenger(scan)
  const first = scavenge()
  expect(scavenge()).toBe(first)
  await Promise.resolve()
  expect(scan).toHaveBeenCalledOnce()

  const next = scavenge()
  expect(next).not.toBe(first)
  expect(scavenge()).toBe(next)
  expect(scan).toHaveBeenCalledOnce()
  fail(new Error("scan failed"))
  await expect(first).rejects.toThrow("scan failed")
  await next
  expect(scan).toHaveBeenCalledTimes(2)
})

it("lets one launch abort without cancelling cleanup for the others", async () => {
  const scan = vi.fn(async () => {})
  const scavenge = createProviderRootScavenger(scan)
  const controller = new AbortController()
  const interrupted = waitForProviderOperation(scavenge(), controller.signal)
  const other = scavenge()
  controller.abort(new Error("disconnected"))
  await expect(interrupted).rejects.toThrow("disconnected")
  await other
  expect(scan).toHaveBeenCalledOnce()
})
