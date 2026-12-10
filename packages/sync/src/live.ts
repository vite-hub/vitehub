import { jsonReplacer } from "./canonical.ts"

import type { SyncLiveEvent } from "./protocol.ts"

const listeners = new WeakMap<object, Map<string, Set<() => void>>>()

/** Wakes the live streams of a table on this Database in this process, after a write committed. */
export function wakeLiveStreams(key: object, name: string): void {
  for (const listener of listeners.get(key)?.get(name) ?? []) listener()
}

function listen(key: object, name: string, listener: () => void): () => void {
  let names = listeners.get(key)
  if (!names) listeners.set(key, names = new Map())
  let set = names.get(name)
  if (!set) names.set(name, set = new Set())
  set.add(listener)
  return () => {
    set.delete(listener)
    if (!set.size) names.delete(name)
  }
}

const pingInterval = 15_000

/** What a live stream does. */
export interface LiveStream {
  /** The key of `wakeLiveStreams()`. */
  key: object
  /** The SQL names of the synced tables whose writes in this process wake the stream. */
  tables: readonly string[]
  signal: AbortSignal
  /** Milliseconds between two checks of the change log. */
  interval: number
  /** Seconds until the stream ends. */
  seconds: number
  /**
   * One check. `first` is `true` for the check when the stream opens. Returns the events to send, whether to check
   * again at once, such as when a pull has `more`, and whether the stream ends, such as when no store is left.
   */
  check: (first: boolean) => Promise<{ events?: readonly SyncLiveEvent<true>[], again?: boolean, end?: boolean }>
}

function format(event: SyncLiveEvent<true>): string {
  const { type, ...data } = event
  return `event: ${type}\ndata: ${JSON.stringify(data, jsonReplacer)}\n\n`
}

/**
 * A `text/event-stream` response that runs `check` when the stream opens, then every `interval`, and at once when a
 * write in this process wakes it. It sends `: open` at once and `: ping` every 15 seconds, and ends after `seconds` or
 * when the client goes away. It checks the time before each check, also between the pages of a backlog.
 */
export function liveResponse(stream: LiveStream): Response {
  const encoder = new TextEncoder()
  let stop = () => {}
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const end = Date.now() + stream.seconds * 1000
      let closed = false
      let woken = false
      let resume: (() => void) | undefined
      const wake = () => {
        woken = true
        resume?.()
      }
      const send = (text: string) => {
        if (closed) return
        try {
          controller.enqueue(encoder.encode(text))
        }
        catch {
          finish()
        }
      }
      const unlisten = stream.tables.map(table => listen(stream.key, table, wake))
      send(": open\n\n")
      const ping = setInterval(() => send(": ping\n\n"), pingInterval)
      const deadline = setTimeout(finish, stream.seconds * 1000)
      function finish() {
        if (closed) return
        closed = true
        for (const stop of unlisten) stop()
        clearInterval(ping)
        clearTimeout(deadline)
        stream.signal.removeEventListener("abort", finish)
        resume?.()
        try {
          controller.close()
        }
        catch {
          // The stream is closed already.
        }
      }
      stop = finish
      stream.signal.addEventListener("abort", finish)
      if (stream.signal.aborted) finish()

      void (async () => {
        let first = true
        try {
          while (!closed && Date.now() < end) {
            woken = false
            const { events = [], again, end: last } = await stream.check(first)
            first = false
            for (const event of events) send(format(event))
            if (last) break
            if (again) continue
            const left = end - Date.now()
            if (!woken && !closed && left > 0) {
              await new Promise<void>((resolve) => {
                const timer = setTimeout(done, Math.min(stream.interval, left))
                function done() {
                  clearTimeout(timer)
                  resume = undefined
                  resolve()
                }
                resume = done
              })
            }
          }
        }
        catch (error) {
          console.error(`[vitehub] The live Sync stream of the tables ${stream.tables.map(table => `"${table}"`).join(", ")} failed.`, error)
        }
        finish()
      })()
    },
    cancel() {
      stop()
    },
  })
  return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "private, no-store", "x-accel-buffering": "no" } })
}
