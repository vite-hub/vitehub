import { createRequire } from "node:module"
import { Worker } from "node:worker_threads"

const workerSource = `
const { parentPort, workerData } = require("node:worker_threads")
const Database = require(workerData.addon)
const db = new Database(workerData.path)
const checkpoint = db.prepare("PRAGMA wal_checkpoint(PASSIVE)")
let reported = false
const timer = setInterval(() => {
  try {
    checkpoint.get()
  } catch (error) {
    if (!reported) parentPort.postMessage({ error: error instanceof Error ? error.message : String(error) })
    reported = true
  }
}, workerData.intervalMs)
parentPort.once("message", () => {
  clearInterval(timer)
  db.close()
  parentPort.close()
})
`

interface Checkpointer {
  references: number
  timer?: ReturnType<typeof setTimeout>
  worker?: Worker
  exited?: Promise<unknown>
}

const checkpointers = new Map<string, Checkpointer>()

function libsqlAddon(): string | undefined {
  for (const from of [() => import.meta.resolve("@libsql/client"), () => import.meta.url]) {
    try {
      return createRequire(from()).resolve("libsql")
    } catch {
      // Try the next resolution base when libsql is not resolvable here.
    }
  }
}

function spawn(path: string, addon: string, intervalMs: number, checkpointer: Checkpointer) {
  const fellBack = (reason: string) => console.warn(`[vitehub] SQLite WAL checkpoints for ${path} fell back to commits: ${reason}`)
  let worker: Worker
  try {
    worker = new Worker(workerSource, { eval: true, workerData: { addon, intervalMs, path } })
  }
  catch (error) {
    fellBack(error instanceof Error ? error.message : String(error))
    return
  }
  worker.on("message", (message: { error?: string }) => {
    if (message.error) fellBack(message.error)
  })
  worker.on("error", error => fellBack(error.message))
  checkpointer.exited = new Promise(resolve => worker.once("exit", resolve))
  checkpointer.worker = worker
  worker.unref()
}

/**
 * Checkpoints the WAL database at `path` every `intervalMs` on a worker thread until every caller
 * has called the returned stop function. The worker starts after the first interval, so a
 * short-lived connection never starts one. Returns undefined when libSQL cannot be resolved.
 */
export function startWalCheckpointer(path: string, intervalMs = 5_000): (() => Promise<void>) | undefined {
  let checkpointer = checkpointers.get(path)
  if (!checkpointer) {
    const addon = libsqlAddon()
    if (!addon) return
    const created: Checkpointer = { references: 0 }
    created.timer = setTimeout(() => spawn(path, addon, intervalMs, created), intervalMs)
    created.timer.unref()
    checkpointer = created
    checkpointers.set(path, checkpointer)
  }
  const owned = checkpointer
  owned.references++
  let stopped = false
  return async () => {
    if (stopped) return
    stopped = true
    if (--owned.references > 0) return
    if (checkpointers.get(path) === owned) checkpointers.delete(path)
    clearTimeout(owned.timer)
    if (!owned.worker) return
    owned.worker.ref()
    owned.worker.postMessage("stop")
    await owned.exited
  }
}
