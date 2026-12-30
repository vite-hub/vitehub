import type { RealtimeRoom } from "@vite-hub/realtime/client"

type RealtimePerson = ReturnType<RealtimeRoom["people"]>[number]

declare global {
  interface Window {
    vitehubTestPresence: (people: RealtimePerson[]) => void
    vitehubTestRoomJoined: boolean
  }
}

const listeners = new Set<() => void>()
let people: RealtimePerson[] = []
window.vitehubTestRoomJoined = false
window.vitehubTestPresence = (next) => {
  people = next
  for (const listener of listeners) listener()
}

export function connectRealtimeRoom(): Pick<RealtimeRoom, "clientId" | "people" | "states" | "status" | "setLocal" | "onUpdate" | "onNotice" | "destroy"> {
  return {
    clientId: 1,
    people: () => people,
    states: () => new Map(),
    status: () => "connected",
    setLocal() {},
    onNotice() {
      window.vitehubTestRoomJoined = true
      return () => {}
    },
    onUpdate(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    destroy() {},
  }
}
