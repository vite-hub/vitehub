/**
 * Durable operations for an HTTP endpoint that deduplicates by account and request id.
 * IndexedDB serializes claims. A crashed tab leaves a timed claim that another tab can take.
 * No lock or transaction stays open while a request runs.
 */
import { backoffDelay, createBrowserEnvironment, randomUUID } from "@vite-hub/internal/browser-environment"
import { shallowRef, watch } from "vue"

import { localTransaction, submitted } from "./client/local.ts"
import { syncErrors } from "./errors.ts"

export interface DeliveryEntry<Input> {
  id: string
  account: string
  group: string
  input: Input
  createdAt: number
  attempts: number
  next: number
  claim?: string
  error?: string
  retryAfter?: number
  paused?: boolean
}

export type DeliveryResult = { failed: string } | { retryAfter: number } | { paused: true } | { sent: true }
export interface DeliveryOptions<Input> {
  name: string
  account: () => string | undefined
  send: (entry: DeliveryEntry<Input>) => Promise<DeliveryResult>
  /** Called after a successful delivery in any tab. */
  onSent?: (id: string) => void
}

export interface DraftRecord {
  key: string[]
  revision: string
  text: string
}

type Signal = { account: string, sent?: string }

function removeDraft(tx: IDBTransaction, draft: DraftRecord) {
  const store = tx.objectStore("draft")
  const read = store.get(draft.key)
  read.onsuccess = () => {
    if (read.result?.revision !== draft.revision) return tx.abort()
    store.delete(draft.key)
  }
}

/** Open the sender once in an application scope, including on routes without an editor. */
export function useDelivery<Input>(options: DeliveryOptions<Input>) {
  const entries = shallowRef<DeliveryEntry<Input>[]>([])
  const error = shallowRef<unknown>()
  const channel = "vitehub-delivery:" + options.name
  const env = createBrowserEnvironment<Signal>({
    channel,
    isMessage: (value): value is Signal => typeof value === "object" && value !== null && typeof Reflect.get(value, "account") === "string",
  })
  let wake: () => void = () => undefined
  let reconnectNow: () => void = () => undefined
  let generation = 0

  const update = async (account: string, change: (rows: DeliveryEntry<Input>[]) => boolean, draft?: DraftRecord) => {
    const key = [options.name, account]
    const before = generation
    const rows = await localTransaction<DeliveryEntry<Input>[]>(draft ? ["delivery", "draft"] : ["delivery"], (tx, finish) => {
      const store = tx.objectStore("delivery")
      const read = store.get(key)
      read.onsuccess = () => {
        const list: DeliveryEntry<Input>[] = read.result ?? []
        if (change(list)) {
          if (list.length) store.put(list, key)
          else store.delete(key)
          if (draft) removeDraft(tx, draft)
        }
        finish(list)
      }
    })
    if (draft) submitted.add(draft)
    if (before === generation && account === options.account()) {
      entries.value = rows
      error.value = undefined
    }
    return rows
  }

  if (typeof window !== "undefined") watch(options.account, (owner, _, cleanup) => {
    generation++
    entries.value = []
    error.value = undefined
    if (!owner) return
    const account = owner
    const current = generation
    const active = () => generation === current && options.account() === account
    let cancel: (() => void) | undefined
    let running = false
    let again = false
    let reconnect = true
    let resume = true

    async function drain() {
      do {
        again = false
        let claimed: DeliveryEntry<Input> | undefined
        let delay = 30_000
        const online = env.isOnline()
        const now = Date.now()
        const rows = await env.lock(channel + ":" + account, () => update(account, rows => {
          const seen = new Set<string>()
          for (const row of rows) {
            if (seen.has(row.group)) continue
            seen.add(row.group)
            if (row.error || !online || !active() || (row.paused && !resume)) continue
            const due = reconnect && !row.claim ? row.retryAfter ?? 0 : row.next
            if (due > now) {
              delay = Math.min(delay, due - now)
              continue
            }
            delete row.paused
            delete row.retryAfter
            row.claim = randomUUID()
            row.next = now + 30_000
            row.attempts++
            claimed = row
            return true
          }
          return false
        }))
        reconnect = false
        if (!active()) return
        const entry = claimed
        if (!entry) {
          if (online) resume = false
          if (!again && (rows.length || env.isVisible())) cancel = env.schedule(wake, rows.length ? delay : 60_000)
          continue
        }
        env.post({ account })
        let result: DeliveryResult | undefined
        try {
          result = await options.send(entry)
        }
        catch {
          result = undefined
        }
        let sent: string | undefined
        await update(account, rows => {
          const index = rows.findIndex(row => row.claim === entry.claim)
          if (index < 0) return false
          const row = rows[index]!
          if (result && "sent" in result) {
            rows.splice(index, 1)
            sent = row.id
          }
          else {
            delete row.claim
            if (result && "failed" in result) row.error = result.failed
            else if (result && "paused" in result) {
              row.paused = true
              resume = false
            }
            else {
              row.next = Date.now() + (result && "retryAfter" in result ? result.retryAfter : backoffDelay(row.attempts - 1, env.random()))
              if (result) row.retryAfter = row.next
            }
          }
          return true
        })
        env.post({ account, sent })
        if (sent && active()) options.onSent?.(sent)
        again = true
      } while (active() && again)
    }

    wake = () => {
      if (!active()) return
      cancel?.()
      if (running) {
        again = true
        return
      }
      running = true
      void drain().catch((cause) => {
        if (active()) {
          error.value = cause
          cancel = env.schedule(wake, 5000)
        }
      }).finally(() => {
        running = false
        if (again && active()) wake()
      })
    }
    reconnectNow = () => {
      reconnect = true
      wake()
    }
    const stopEvents = env.listen((event) => {
      if (event === "online" || event === "visible") {
        reconnect = true
        wake()
      }
    })
    const stopMessages = env.receive((message) => {
      if (message.account !== account) return
      if (message.sent) options.onSent?.(message.sent)
      wake()
    })
    cleanup(() => {
      generation++
      stopEvents()
      stopMessages()
      cancel?.()
    })
    wake()
  }, { immediate: true, flush: "sync" })

  async function revise(id: string, dismiss: boolean) {
    const account = options.account()
    if (!account) return
    await update(account, rows => {
      const index = rows.findIndex(row => row.id === id && row.error)
      if (index === -1) return false
      if (dismiss) rows.splice(index, 1)
      else {
        const entry = rows[index]!
        delete entry.error
        entry.next = 0
      }
      return true
    })
    env.post({ account })
    wake()
  }

  return {
    entries,
    error,
    wake: () => reconnectNow(),
    retry: (id: string) => revise(id, false),
    dismiss: (id: string) => revise(id, true),
    async enqueue(group: string, input: Input, draft?: DraftRecord) {
      const account = options.account()
      if (!account || (draft && draft.key[0] !== account)) throw syncErrors.SYNC_ACCOUNT_CHANGED()
      const id = randomUUID()
      await update(account, rows => {
        rows.push({ id, group, input, account, attempts: 0, createdAt: Date.now(), next: 0 })
        return true
      }, draft)
      env.post({ account })
      wake()
      return id
    },
  }
}
