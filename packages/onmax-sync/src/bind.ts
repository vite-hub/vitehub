import type { createDocument } from "./document.ts"
import type { SyncConnection, SyncStatus } from "./index.ts"

type SyncDocument = ReturnType<typeof createDocument>
type Relay = (update: string) => void
const bindings = new WeakMap<SyncDocument, Set<Relay>>()

function encode(bytes: Uint8Array) {
  let binary = ""
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  }
  return btoa(binary)
}

function decode(update: string) {
  const binary = atob(update)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

export function bindDocument(connection: SyncConnection, document: SyncDocument, topic = "document") {
  const peers = bindings.get(document) ?? new Set<Relay>()
  const relay = (update: string) => connection.send(topic, update)
  bindings.set(document, peers)

  function apply(update: string) {
    if (!document.apply(decode(update))) return
    for (const peer of peers) {
      if (peer !== relay) peer(update)
    }
  }

  let awaitingVector = false
  let offUpdate: (() => void) | undefined
  function join(status: SyncStatus) {
    awaitingVector = status === "connected"
    if (awaitingVector) {
      peers.add(relay)
      offUpdate = document.onUpdate(send)
      connection.send(topic, [0, document.stateVector()])
    }
    else {
      peers.delete(relay)
      offUpdate?.()
      offUpdate = undefined
    }
  }

  function send(update: Uint8Array) {
    relay(encode(update))
  }

  const off = connection.on(topic, (message) => {
    try {
      if (typeof message === "string") {
        apply(message)
        return
      }
      if (!Array.isArray(message)) return
      if (message[0] === 0 && message.length === 2) {
        const delta = document.encode(message[1], send)
        awaitingVector = false
        connection.send(topic, [1, document.stateVector(), encode(delta)])
      }
      if (message[0] === 1 && message.length === 3 && typeof message[2] === "string") {
        const delta = awaitingVector && document.encode(message[1], send)
        apply(message[2])
        awaitingVector = false
        if (delta) send(delta)
      }
    }
    catch {
      return
    }
  })
  const offStatus = connection.onStatus(join)
  join(connection.status())
  return () => {
    join("disconnected")
    off()
    offStatus()
  }
}
