import type { SyncDocument } from "./document.ts"
import { raise } from "./errors.ts"
import type { SyncConnection, SyncStatus } from "./index.ts"

const incomingFrames = new WeakMap<Uint8Array, string>()

function encode(bytes: Uint8Array) {
  if (bytes.toBase64) return bytes.toBase64()
  if (typeof Buffer !== "undefined") return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64")
  let binary = ""
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  }
  return btoa(binary)
}

function decode(update: string) {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(update)
  const binary = atob(update)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

export function bindDocument(connection: SyncConnection, document: SyncDocument, topic = "document") {
  const origin = Symbol(topic)
  function apply(frame: string) {
    const update = decode(frame)
    incomingFrames.set(update, frame)
    try {
      document.apply(update, origin)
    }
    finally {
      incomingFrames.delete(update)
    }
  }

  let awaitingVector = false
  let offUpdate: (() => void) | undefined
  function join(status: SyncStatus) {
    awaitingVector = status === "connected"
    if (awaitingVector) {
      offUpdate = document.onUpdate(send)
      connection.send(topic, [0, document.stateVector()])
    }
    else {
      offUpdate?.()
      offUpdate = undefined
    }
  }

  function send(update: Uint8Array, source?: unknown) {
    if (source !== origin) connection.send(topic, incomingFrames.get(update) ?? encode(update))
  }

  const off = connection.on(topic, (message) => {
    if (typeof message === "string") return apply(message)
    if (!Array.isArray(message)) raise("DOCUMENT_UPDATE_INVALID")
    if (message[0] === 0 && message.length === 2) {
      const delta = document.encode(message[1], send)
      awaitingVector = false
      connection.send(topic, [1, document.stateVector(), encode(delta)])
    }
    else if (message[0] === 1 && message.length === 3 && typeof message[2] === "string") {
      const delta = awaitingVector && document.encode(message[1], send)
      apply(message[2])
      awaitingVector = false
      if (delta) send(delta)
    }
    else raise("DOCUMENT_UPDATE_INVALID")
  })
  const offStatus = connection.onStatus(join)
  join(connection.status())
  return () => {
    join("disconnected")
    off()
    offStatus()
  }
}
