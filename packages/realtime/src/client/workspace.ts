import type { Decoder } from "lib0/decoding"
import { WebsocketProvider } from "y-websocket"
import * as Y from "yjs"

import { keepRealtimeSocketAlive } from "../keepalive.ts"
import { decodeWorkspaceChangePayload, encodeWorkspaceChange, messageWorkspaceChange, workspaceChangeLimit, workspaceChangeWindowMs, workspaceRoomId } from "../protocol.ts"
import type { RealtimeWorkspaceChange } from "../types.ts"

const intervalMs = Math.floor(workspaceChangeWindowMs / workspaceChangeLimit) + 1

export function createWorkspaceConnection(url: string, receive: (change: RealtimeWorkspaceChange) => void, params?: Record<string, string>) {
  const provider = new WebsocketProvider(url, encodeURIComponent(workspaceRoomId), new Y.Doc(), {
    connect: false,
    disableBc: true,
    params: { ...params, workspace: "events" },
  })
  provider.awareness.setLocalState(null)
  keepRealtimeSocketAlive(provider)
  provider.messageHandlers[messageWorkspaceChange] = (_encoder, decoder) => {
    // SAFETY: y-websocket passes the lib0 decoder positioned after the workspace change message type.
    const change = decodeWorkspaceChangePayload(decoder as Decoder)
    if (change) receive(change)
  }
  provider.on("status", ({ status }) => {
    if (status === "connected") flush()
  })

  const pending: Uint8Array<ArrayBuffer>[] = []
  let timer: ReturnType<typeof setTimeout> | undefined
  function flush() {
    const socket = provider.ws
    const next = pending[0]
    if (timer !== undefined || !next || !provider.wsconnected || !socket || socket.readyState !== socket.OPEN) return
    socket.send(next)
    pending.shift()
    timer = setTimeout(() => {
      timer = undefined
      flush()
    }, intervalMs)
  }

  function clear() {
    clearTimeout(timer)
    timer = undefined
    pending.length = 0
  }

  return {
    connect: () => provider.connect(),
    notify(change: RealtimeWorkspaceChange) {
      pending.push(Uint8Array.from(encodeWorkspaceChange(change)))
      flush()
    },
    disconnect() {
      clear()
      provider.disconnect()
    },
    destroy() {
      clear()
      provider.destroy()
      provider.doc.destroy()
    },
  }
}
