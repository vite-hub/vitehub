import type { Lease, LeaseRecord, LeaseStore } from "@vite-hub/runtime"

export interface LeaseLoopOptions {
  key: string
  leases: LeaseStore
  owner: string
  /** How long the Lease lasts without a renewal. */
  ttlMs: number
  /** How often the server renews the Lease or tries to take it. */
  intervalMs: number
  /** Called when this server takes the Lease. */
  promote: () => void
  /** Called when this server loses the Lease or stops. The Lease is released after it resolves. */
  demote: () => Promise<void>
  onError: (error: unknown) => void
}

export interface LeaseLoop {
  /** Whether this server holds the Lease now. */
  current(): LeaseRecord | undefined
  /** The owner of the Lease, when this server holds it or the last check saw another holder. */
  holder(): string | undefined
  /** Stops trying, demotes this server when it holds the Lease, and releases the Lease. */
  stop(): Promise<void>
}

interface Term {
  lease: Lease
  deadline: number
  expiry?: ReturnType<typeof setTimeout>
  cleanup?: Promise<void>
}

/**
 * Keeps one holder of a Lease across servers. Each server tries to take it every `intervalMs`. The holder renews it
 * and demotes itself when a renewal says that the Lease is gone, or when no renewal succeeds before the Lease can
 * expire. The holder counts time from before each renewal, and the Lease expires on the clock of the store, so host
 * clocks do not need to agree. A holder that stops is replaced within `ttlMs + intervalMs`.
 */
export function startLeaseLoop(options: LeaseLoopOptions): LeaseLoop {
  const windowMs = options.ttlMs - Math.min(options.intervalMs, options.ttlMs / 2)
  const ttl = `${options.ttlMs}ms` as const
  let term: Term | undefined
  let peer: string | undefined
  let peerKnown = false
  let peerRequested = false
  let pending: Promise<void> | undefined
  let retiring: Promise<void> | undefined
  let stopped = false
  let stopping: Promise<void> | undefined

  function demote(held: Term): Promise<void> {
    return held.cleanup ??= options.demote().catch(options.onError)
  }

  function retire(held: Term): Promise<void> {
    if (term === held) {
      term = undefined
      peer = undefined
      peerKnown = false
      peerRequested = false
    }
    clearTimeout(held.expiry)
    retiring ??= demote(held).then(async () => {
      const [error] = await held.lease.release()
      if (error) options.onError(error)
    }).finally(() => {
      retiring = undefined
    })
    return retiring
  }

  function expireAt(held: Term, deadline: number): void {
    clearTimeout(held.expiry)
    held.deadline = deadline
    held.expiry = setTimeout(() => {
      if (term === held) void retire(held)
    }, Math.max(0, deadline - performance.now()))
    held.expiry.unref?.()
  }

  async function take(): Promise<void> {
    const deadline = performance.now() + windowMs
    const [error, lease] = await options.leases.acquire(options.key, { owner: options.owner, ttl })
    if (error) {
      peerKnown = false
      return options.onError(error)
    }
    if (!lease) {
      if (!peerKnown || peerRequested) {
        peerRequested = false
        const [readError, current] = await options.leases.get(options.key)
        if (readError || !current) {
          peer = undefined
          peerKnown = false
        }
        else {
          peer = current.owner
          peerKnown = true
        }
      }
      return
    }
    if (stopped || performance.now() >= deadline) {
      await lease.release()
      return
    }
    peer = undefined
    peerKnown = false
    peerRequested = false
    const held: Term = { lease, deadline }
    term = held
    expireAt(held, deadline)
    options.promote()
  }

  async function keep(held: Term): Promise<void> {
    const deadline = performance.now() + windowMs
    const [error, renewed] = await held.lease.renew({ ttl })
    if (term !== held) return
    if (error) return options.onError(error)
    if (!renewed) return void retire(held)
    expireAt(held, deadline)
  }

  function tick(): void {
    if (pending || retiring || (stopped && !term)) return
    pending = (term ? keep(term) : take()).catch(options.onError).finally(() => {
      pending = undefined
    })
  }

  const timer = setInterval(tick, options.intervalMs)
  timer.unref?.()
  tick()

  return {
    current: () => term && performance.now() < term.deadline ? term.lease : undefined,
    holder: () => {
      if (term) return options.owner
      peerRequested = true
      return peer
    },
    stop() {
      stopped = true
      return stopping ??= (async () => {
        if (!term) await pending
        const held = term
        if (held) {
          await demote(held)
          if (term === held) await retire(held)
        }
        await retiring
      })().finally(() => clearInterval(timer))
    },
  }
}
