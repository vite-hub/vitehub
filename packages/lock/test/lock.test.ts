import { execFile, fork } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import { expect, it, onTestFinished } from "vitest"

import { lock } from "../src/index.ts"

const worker = join(import.meta.dirname, "worker.mjs")

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "vitehub-lock-"))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  return join(dir, "record")
}

it("locks a missing record and leaves the resource alone", async () => {
  const file = await fixture()
  const release = await lock(file)
  await expect(lock(file)).rejects.toMatchObject({ code: "ELOCKED" })
  const next = lock(file, { timeout: 1000 })
  release()
  const second = await next
  release()
  await expect(lock(file)).rejects.toMatchObject({ code: "ELOCKED" })
  second()
  await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" })
})

it("aborts before and during a wait without taking the next turn", async () => {
  const file = await fixture()
  const controller = new AbortController()
  const release = await lock(file)
  const waiting = lock(file, { timeout: 5000, signal: controller.signal })
  const reason = new Error("cancelled")
  controller.abort(reason)
  await expect(waiting).rejects.toBe(reason)
  release()
  await expect(lock(file, { signal: controller.signal })).rejects.toBe(reason)
  const next = await lock(file)
  next()
})

it("does not block the event loop or accept a late release", async () => {
  const file = await fixture()
  const release = await lock(file)
  await expect(lock(file, { timeout: 10 })).rejects.toMatchObject({ code: "ELOCKED" })
  const waiting = lock(file, { timeout: 1000 })
  setTimeout(release, 5)
  const next = await waiting
  next()
})

it("propagates filesystem failures and invalid options", async () => {
  const file = await fixture()
  await expect(lock(join(file, "missing"))).rejects.toMatchObject({ code: "ERR_SQLITE_ERROR" })
  await expect(lock("")).rejects.toMatchObject({ name: "TypeError", code: "ERR_INVALID_ARG_VALUE" })
  for (const timeout of [-1, NaN, Infinity]) await expect(lock(file, { timeout })).rejects.toMatchObject({ name: "RangeError", code: "ERR_OUT_OF_RANGE" })
})

it("serializes read-modify-write across eight independent processes", async () => {
  const file = await fixture()
  await writeFile(file, Buffer.alloc(4))
  const run = promisify(execFile)
  const workers = await Promise.allSettled(Array.from({ length: 8 }, () => run(process.execPath, [worker, file, "50"], { timeout: 50_000 })))
  for (const result of workers) {
    if (result.status === "rejected") throw result.reason
  }
  expect((await readFile(file)).readUInt32LE()).toBe(400)
}, 60_000)

it("keeps the lock through garbage collection and process suspension until the owner dies", async () => {
  const file = await fixture()
  const child = fork(worker, [file], { execArgv: ["--expose-gc"] })
  const exited = once(child, "exit")
  try {
    expect(await Promise.race([once(child, "message"), exited])).toEqual(["locked", undefined])
    if (process.platform !== "win32") child.kill("SIGSTOP")
    await expect(lock(file, { timeout: 50 })).rejects.toMatchObject({ code: "ELOCKED" })
    if (process.platform !== "win32") child.kill("SIGCONT")
    await expect(lock(file)).rejects.toMatchObject({ code: "ELOCKED" })
  }
  finally {
    child.kill("SIGKILL")
    await exited
  }
  const release = await lock(file)
  release()
}, 15_000)

it("handles abort and timeout while queued and hands off to the next in-process waiter in FIFO order", async () => {
  const file = await fixture()
  const release = await lock(file)
  const controller = new AbortController()
  const abortReason = new Error("queued-abort")

  const aborted = lock(file, { timeout: 5000, signal: controller.signal })
  const timedOut = lock(file, { timeout: 25 })
  const order: string[] = []
  const third = lock(file, { timeout: 5000 }).then((rel) => {
    order.push("third")
    return rel
  })
  const fourth = lock(file, { timeout: 5000 }).then((rel) => {
    order.push("fourth")
    return rel
  })

  controller.abort(abortReason)
  await expect(aborted).rejects.toBe(abortReason)
  await expect(timedOut).rejects.toMatchObject({ code: "ELOCKED" })

  release()
  const releaseThird = await third
  await expect(lock(file)).rejects.toMatchObject({ code: "ELOCKED" })
  releaseThird()
  const releaseFourth = await fourth
  releaseFourth()
  expect(order).toEqual(["third", "fourth"])
})

it("keeps FIFO order when callers cancel in the middle and at the end of the queue", async () => {
  const file = await fixture()
  const release = await lock(file)
  const order: number[] = []
  const wait = (id: number, signal?: AbortSignal) => lock(file, { timeout: 5000, signal }).then((unlock) => {
    order.push(id)
    unlock()
  })
  const middle = new AbortController()
  const last = new AbortController()
  const first = wait(1)
  const second = wait(2, middle.signal)
  const third = wait(3)
  const fourth = wait(4, last.signal)
  middle.abort()
  last.abort()
  await expect(second).rejects.toBe(middle.signal.reason)
  await expect(fourth).rejects.toBe(last.signal.reason)
  const fifth = wait(5)
  release()
  await Promise.all([first, third, fifth])
  expect(order).toEqual([1, 3, 5])
})

it("promotes the next queued waiter when the active acquirer times out against another process", async () => {
  const file = await fixture()
  const child = fork(worker, [file], { execArgv: ["--expose-gc"] })
  const exited = once(child, "exit")
  try {
    expect(await Promise.race([once(child, "message"), exited])).toEqual(["locked", undefined])
    const shortWait = lock(file, { timeout: 30 })
    const longWait = lock(file, { timeout: 5000 })
    await expect(shortWait).rejects.toMatchObject({ code: "ELOCKED" })
    child.kill("SIGKILL")
    await exited
    const release = await longWait
    release()
  }
  finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL")
      await exited
    }
  }
}, 15_000)
