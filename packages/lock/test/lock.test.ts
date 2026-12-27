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
