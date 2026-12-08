import availability from "#vitehub/realtime/availability"
import { describe, expect, it } from "vitest"

import { defineCapabilityConformance } from "../../../internal/test-utils/conformance.ts"
import { useRealtime } from "../../src/server.ts"
import { encodeRealtimeRequestFrame } from "../../src/protocol.ts"
import { sendAwareness, settle } from "../harness.ts"

import type { RealtimePresenceDefinition } from "../../src/types.ts"
import type { TestClient } from "../harness.ts"
import type { RealtimeConformanceHost } from "./host.ts"

export function enableDriver(driver: "cloudflare" | "memory" | "postgres" | "redis"): void {
  Object.assign(availability, { available: true, driver })
}

export const conformanceDefinition: RealtimePresenceDefinition = { access: "public", document: false, requests: true }

async function waitFor(check: () => boolean, timeout = 5_000): Promise<boolean> {
  const deadline = Date.now() + timeout
  while (!check() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20))
  return check()
}

function answer(client: TestClient, body: unknown): void {
  const request = client.requests.at(-1)
  if (!request) throw new Error("The client got no request.")
  const hooks = (client.response as Response & { crossws: { message(peer: object, message: { uint8Array(): Uint8Array }): void } }).crossws
  hooks.message(client.peer, { uint8Array: () => encodeRealtimeRequestFrame({ kind: "answer", id: request.id, ok: true, body }) })
}

export function defineRealtimeConformance(host: RealtimeConformanceHost): void {
  defineCapabilityConformance({
    primitive: "REALTIME",
    capabilities: host.capabilities,
    operations: {},
    facts: ["crossInstanceNotices", "crossInstanceRequests", "noticeReplay", "people", "request"],
  })

  describe(`${host.name} room handle`, () => {
    it("reports the capabilities of the driver", async () => {
      const session = await host.open(1)
      try {
        expect(await session.call(async () => useRealtime("docs").capabilities)).toBe(host.capabilities)
      }
      finally {
        await session.close()
      }
    })

    it("notifies the browser in a room and counts it", async () => {
      const session = await host.open(1)
      const room = `page-${crypto.randomUUID()}`
      try {
        const page = await session.servers[0]!.connect(room)
        await settle()
        const result = await session.call(() => useRealtime("docs").room(room).notify({ kind: "saved" }))
        expect(result).toEqual([undefined, { delivered: 1 }])
        await expect.poll(() => page.notices).toEqual([{ kind: "saved" }])
      }
      finally {
        await session.close()
      }
    })

    it("delivers a notice to no one when the room is empty, and keeps no history", async () => {
      const session = await host.open(1)
      const room = `page-${crypto.randomUUID()}`
      try {
        const result = await session.call(() => useRealtime("docs").room(room).notify({ kind: "missed" }))
        expect(result).toEqual([undefined, { delivered: 0 }])
        const late = await session.servers[0]!.connect(room)
        await settle()
        expect(host.capabilities.noticeReplay).toBe(false)
        expect(late.notices).toEqual([])
      }
      finally {
        await session.close()
      }
    })

    it("asks the one browser in a room and resolves its answer", async () => {
      const session = await host.open(1)
      const room = `page-${crypto.randomUUID()}`
      try {
        const page = await session.servers[0]!.connect(room)
        await settle()
        const pending = session.call(() => useRealtime("docs").room(room).request({ method: "snapshot" }, { wait: "0ms" }))
        await expect.poll(() => page.requests.length).toBe(1)
        answer(page, { title: "Home" })
        await expect(pending).resolves.toEqual([undefined, { title: "Home" }])
      }
      finally {
        await session.close()
      }
    })

    it("names the empty room", async () => {
      const session = await host.open(1)
      const room = `page-${crypto.randomUUID()}`
      try {
        const [error] = await session.call(() => useRealtime("docs").room(room).request({}, { wait: "0ms" }))
        expect(error?.code).toBe(host.emptyCode)
      }
      finally {
        await session.close()
      }
    })

    it("lists the people in a room", async () => {
      const session = await host.open(1)
      const room = `page-${crypto.randomUUID()}`
      try {
        const page = await session.servers[0]!.connect(room, { clientId: true })
        await settle()
        sendAwareness(page, { user: { id: "ada", name: "Ada", color: "#00aaff" } })
        await settle()
        const [error, people] = await session.call(() => useRealtime("docs").room(room).people())
        expect(error).toBeUndefined()
        expect(people?.map(person => person.id)).toEqual(["ada"])
      }
      finally {
        await session.close()
      }
    })

    it.runIf(host.maxServers > 1)("reaches a browser on another instance with a notice", async () => {
      const session = await host.open(2)
      const room = `page-${crypto.randomUUID()}`
      try {
        session.detach(0)
        const page = await session.servers[0]!.connect(room)
        await settle()
        const deadline = Date.now() + 5_000
        while (page.notices.length === 0 && Date.now() < deadline) {
          const [error, sent] = await session.call(() => useRealtime("docs").room(room).notify({ kind: "elsewhere" }))
          expect(error).toBeUndefined()
          expect(sent).toEqual({ delivered: 0 })
          await waitFor(() => page.notices.length > 0, 200)
        }
        expect(page.notices.length).toBeGreaterThan(0)
        expect(page.notices.every(notice => JSON.stringify(notice) === JSON.stringify({ kind: "elsewhere" }))).toBe(true)
        expect(host.capabilities.crossInstanceNotices).toBe(true)
      }
      finally {
        await session.close()
      }
    })

    it.runIf(host.maxServers > 1)("does not route a request to a browser on another instance", async () => {
      const session = await host.open(2)
      const room = `page-${crypto.randomUUID()}`
      try {
        session.detach(0)
        const page = await session.servers[0]!.connect(room)
        await settle()
        const [error] = await session.call(() => useRealtime("docs").room(room).request({}, { wait: "0ms" }))
        expect(error?.code).toBe("REALTIME_ROOM_ELSEWHERE")
        expect(page.requests).toEqual([])
        expect(host.capabilities.crossInstanceRequests).toBe(false)
      }
      finally {
        await session.close()
      }
    })
  })
}
