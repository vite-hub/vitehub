import type { SyncSocket } from "./index.ts"

export function createSocket(peer: { send(data: string): void, close(): void }): SyncSocket & { receive(data: unknown): void, closed(code?: number): void } {
  let readyState = 1
  const events = new EventTarget()
  function closed(code?: number) {
    if (readyState === 3) return
    readyState = 3
    events.dispatchEvent(Object.assign(new Event("close"), { code }))
  }

  return {
    get readyState() { return readyState },
    send(data: string) { peer.send(data) },
    close() {
      if (readyState === 3) return
      closed()
      peer.close()
    },
    receive(data: unknown) {
      if (readyState === 1) events.dispatchEvent(Object.assign(new Event("message"), { data }))
    },
    closed,
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
  }
}
