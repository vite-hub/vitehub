import { Worker } from "node:worker_threads"

export interface EventLoopWatchOptions {
  /** How long the event loop may stay blocked before the server logs it. Default: 10 000 ms. */
  afterMs?: number
  /** Writes the line that the main thread logs when the event loop runs again. Default: `console.warn`. */
  log?: (message: string) => void
}

export interface EventLoopWatch {
  stop: () => void
}

export const defaultEventLoopWarningMs = 10_000

const stillBlockedRepeatMs = 60_000

const watcherSource = `
const { readFileSync, writeSync } = process.getBuiltinModule("node:fs")
const { workerData } = process.getBuiltinModule("node:worker_threads")
const { afterMs, beat, repeatMs, tickMs } = workerData
const states = {
  D: "waiting in the kernel, usually for disk or network storage",
  R: "running: a synchronous task holds the thread",
  S: "sleeping in a synchronous call",
  T: "stopped by a signal or a debugger",
}
function mainThread() {
  try {
    const stat = readFileSync("/proc/self/task/" + process.pid + "/stat", "utf8")
    const state = stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3)
    let wchan = ""
    try { wchan = readFileSync("/proc/self/task/" + process.pid + "/wchan", "utf8").trim() } catch {}
    return " Main thread: " + state + " (" + (states[state] || "see proc(5)") + ")" + (wchan && wchan !== "0" ? ", in the kernel function " + wchan : "") + "."
  } catch {
    return ""
  }
}
let reported = 0n
let next = afterMs
setInterval(() => {
  const last = Atomics.load(beat, 0)
  if (last !== reported) {
    reported = last
    next = afterMs
  }
  const blocked = Date.now() - Number(last)
  if (blocked < next) return
  next += repeatMs
  try {
    writeSync(2, "[vitehub] The event loop has not run for " + (blocked / 1000).toFixed(1) + " s, so the server answers no request and runs no timer." + mainThread() + "\\n")
  } catch {}
}, tickMs)
`

/**
 * Logs when the event loop of this process stops running for `afterMs`. A worker thread reports while the loop is
 * blocked, every minute, straight to file descriptor 2, since a worker's `console` waits for the main thread. On Linux
 * it adds the state of the main thread, whose thread id is the process id, and the kernel function it waits in. The
 * main thread logs how long it was blocked when it runs again.
 * A Node server boots it, so a server that hangs on a synchronous call, such as a local SQLite file on a stalled disk,
 * says so in its log.
 */
export function watchEventLoop(options: EventLoopWatchOptions = {}): EventLoopWatch {
  const afterMs = options.afterMs ?? defaultEventLoopWarningMs
  const log = options.log ?? (message => console.warn(message))
  const tickMs = Math.max(10, Math.min(1_000, Math.floor(afterMs / 4)))
  const beat = new BigInt64Array(new SharedArrayBuffer(8))
  let last = Date.now()
  Atomics.store(beat, 0, BigInt(last))
  const timer = setInterval(() => {
    const now = Date.now()
    if (now - last >= afterMs) log(`[vitehub] The event loop was blocked for ${((now - last) / 1000).toFixed(1)} s. Requests and timers waited until it ran again.`)
    last = now
    Atomics.store(beat, 0, BigInt(now))
  }, tickMs)
  timer.unref()
  const worker = new Worker(watcherSource, { eval: true, workerData: { afterMs, beat, repeatMs: stillBlockedRepeatMs, tickMs } })
  worker.unref()
  worker.on("error", error => log(`[vitehub] The event loop watcher stopped: ${error instanceof Error ? error.message : String(error)}`))
  return {
    stop() {
      clearInterval(timer)
      void worker.terminate()
    },
  }
}
