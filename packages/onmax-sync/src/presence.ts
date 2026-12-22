import type { SyncConnection, SyncStatus } from "./index.ts"

export interface PresenceOptions {
  topic?: string
  timeout?: number
}

type Channel = Pick<SyncConnection, "send" | "on" | "status" | "onStatus">

const lastSequenceByChannel = new WeakMap<Channel, number>()

export function createPresence<State>(channel: Channel, actor: string, { topic = "presence", timeout = 30_000 }: PresenceOptions = {}) {
  const states = new Map<string, State>()
  const peers = new Map<string, { sequence: number, seen: number }>()
  const listeners = new Set<(states: ReadonlyMap<string, State>) => void>()
  let sequence = 0
  let timer: ReturnType<typeof setInterval> | undefined
  let destroyed = false

  function changed() {
    for (const listener of listeners) listener(states)
  }

  function next() {
    sequence = (lastSequenceByChannel.get(channel) ?? 0) + 1
    lastSequenceByChannel.set(channel, sequence)
    return sequence
  }

  function publish() {
    if (states.has(actor)) channel.send(topic, [actor, sequence, states.get(actor)])
  }

  function set(state: State | null) {
    if (destroyed) return
    if (state === null) {
      if (!states.delete(actor)) return
    }
    else states.set(actor, state)
    channel.send(topic, [actor, next(), state])
    changed()
  }

  const off = channel.on(topic, (message) => {
    if (message === null) return publish()
    if (!Array.isArray(message) || message.length !== 3) return
    const [id, seq, state] = message
    if (typeof id !== "string" || id === actor || !Number.isSafeInteger(seq) || seq < 1) return
    const previous = peers.get(id)
    if (previous && seq <= previous.sequence) {
      if (seq === previous.sequence) previous.seen = Date.now()
      return
    }
    peers.set(id, { sequence: seq, seen: Date.now() })
    if (state === null) {
      if (!states.delete(id)) return
    }
    else states.set(id, state)
    changed()
  })

  function tick() {
    publish()
    const cutoff = Date.now() - timeout
    let removed = false
    for (const [id, peer] of peers) {
      if (peer.seen > cutoff) continue
      peers.delete(id)
      if (states.delete(id)) removed = true
    }
    if (removed) changed()
  }

  function update(status: SyncStatus) {
    clearInterval(timer)
    if (status === "connected") {
      timer = setInterval(tick, timeout / 3)
      channel.send(topic, null)
      publish()
    }
    else {
      const size = states.size
      for (const id of peers.keys()) states.delete(id)
      peers.clear()
      if (states.size !== size) changed()
    }
  }

  const offStatus = channel.onStatus(update)
  update(channel.status())

  return {
    set,
    states: (): ReadonlyMap<string, State> => states,
    onChange(listener: (states: ReadonlyMap<string, State>) => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    destroy() {
      if (destroyed) return
      destroyed = true
      clearInterval(timer)
      off()
      offStatus()
      if (states.has(actor)) channel.send(topic, [actor, next(), null])
      listeners.clear()
      states.clear()
      peers.clear()
    },
  }
}
