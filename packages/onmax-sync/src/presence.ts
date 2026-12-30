import type { SyncConnection, SyncStatus } from "./index.ts"

export interface PresenceOptions {
  topic?: string
  timeout?: number
}

type Channel = Pick<SyncConnection, "send" | "on" | "status" | "onStatus">

export type Presence<State> = ReturnType<typeof createPresence<State>>
type Frame = [string, number, unknown]

function isFrame(message: unknown): message is Frame {
  return Array.isArray(message) && message.length === 3 && typeof message[0] === "string" && Number.isSafeInteger(message[1]) && message[1] > 0
}

let lastSequence = 0

function nextSequence() {
  lastSequence = Math.max(Date.now() * 1000, lastSequence + 1)
  return lastSequence
}

export function createPresence<State>(channel: Channel, actor: string = crypto.randomUUID(), { topic = "presence", timeout = 30_000 }: PresenceOptions = {}) {
  const states = new Map<string, State>()
  const peers = new Map<string, { sequence: number, seen: number }>()
  const listeners = new Set<(states: ReadonlyMap<string, State>) => void>()
  let snapshot: ReadonlyMap<string, State> | undefined
  let sequence = 0
  let timer: ReturnType<typeof setInterval> | undefined
  let destroyed = false

  function current() {
    return snapshot ??= new Map(states)
  }

  function changed() {
    snapshot = undefined
    for (const listener of listeners) listener(current())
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
    sequence = nextSequence()
    channel.send(topic, [actor, sequence, state])
    changed()
  }

  const off = channel.on(topic, (message) => {
    if (message === null) return publish()
    if (!isFrame(message) || message[0] === actor) return
    const [id, seq, state] = message
    const previous = peers.get(id)
    if (previous && seq <= previous.sequence) {
      if (seq === previous.sequence) previous.seen = Date.now()
      return
    }
    peers.set(id, { sequence: seq, seen: Date.now() })
    if (state === null) {
      if (!states.delete(id)) return
    }
    // SAFETY: Peers on this topic must agree on State. isFrame checks only the envelope.
    else states.set(id, state as State)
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
    actor,
    set,
    states: current,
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
      if (states.has(actor)) channel.send(topic, [actor, nextSequence(), null])
      listeners.clear()
      states.clear()
      snapshot = undefined
      peers.clear()
    },
  }
}

export function createPresenceRoom({ topic = "presence", timeout = 30_000 }: PresenceOptions = {}) {
  const members = new Set<Channel>()
  const active = new Map<string, { frame: Frame, seen: number }>()

  function bind(channel: Channel) {
    let actor: string | undefined
    let lastReceived = 0

    function relay(frame: Frame) {
      for (const peer of members) {
        if (peer !== channel) peer.send(topic, frame)
      }
    }

    function leave() {
      if (actor !== undefined && active.delete(actor)) relay([actor, nextSequence(), null])
      actor = undefined
    }

    function replay() {
      const cutoff = Date.now() - timeout
      for (const { frame, seen } of active.values()) {
        if (frame[0] !== actor && seen > cutoff) channel.send(topic, frame)
      }
    }

    const off = channel.on(topic, (message) => {
      if (message === null) return replay()
      if (!isFrame(message)) return
      const [id, seq, state] = message
      if (actor === undefined) {
        if (state === null || seq <= lastReceived || active.has(id)) return
        actor = id
      }
      if (id !== actor || seq < lastReceived) return
      const previous = active.get(id)
      if (seq === lastReceived) {
        if (!previous) return
        previous.seen = Date.now()
        return relay(previous.frame)
      }
      lastReceived = seq
      if (state === null) return leave()
      const frame: Frame = [id, nextSequence(), state]
      active.set(id, { frame, seen: Date.now() })
      relay(frame)
    })

    function update(status: SyncStatus) {
      if (status === "connected") {
        members.add(channel)
        replay()
        channel.send(topic, null)
      }
      else {
        members.delete(channel)
        leave()
        lastReceived = 0
      }
    }

    const offStatus = channel.onStatus(update)
    update(channel.status())
    return () => {
      off()
      offStatus()
      update("disconnected")
    }
  }

  return { bind }
}
