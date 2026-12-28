import * as decoding from "lib0/decoding"
import { runWithActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { describe, expect, it } from "vitest"

import type { RealtimePresenceDefinition } from "../src/types.ts"
import { decodeRealtimeRequestFramePayload, encodeRealtimeRequestFrame, messageRealtimeRequest } from "../src/protocol.ts"
import { useRealtime } from "../src/server.ts"
import { inspectCapabilities } from "@vite-hub/runtime/capabilities"
import { cloudflareCapabilities } from "../src/capabilities.ts"
import { FakeSql, createTestServer, sendAwareness, settle } from "./harness.ts"
import type { TestClient } from "./harness.ts"

const pages: RealtimePresenceDefinition = { access: "public", document: false, requests: true }

function answer(client: TestClient, value: { ok: true, body: unknown } | { ok: false, why: string }, peer: object = client.peer) {
  const request = client.requests.at(-1)
  if (!request) throw new Error("The client got no request.")
  const hooks = (client.response as Response & { crossws: { message(peer: object, message: { uint8Array(): Uint8Array }): void } }).crossws
  hooks.message(peer, { uint8Array: () => encodeRealtimeRequestFrame({ kind: "answer", id: request.id, ...value }) })
}

describe("room.request()", () => {
  it("encodes request and answer frames, and reads nothing else as one", () => {
    const frame = encodeRealtimeRequestFrame({ kind: "request", id: "r1", body: { method: "snapshot" } })
    const decoder = decoding.createDecoder(frame)
    expect(decoding.readVarUint(decoder)).toBe(messageRealtimeRequest)
    expect(decodeRealtimeRequestFramePayload(decoder)).toEqual({ kind: "request", id: "r1", body: { method: "snapshot" } })
    const bad = decoding.createDecoder(encodeRealtimeRequestFrame({ kind: "answer", id: "", ok: true, body: 1 }))
    decoding.readVarUint(bad)
    expect(decodeRealtimeRequestFramePayload(bad)).toBeUndefined()
  })

  it("returns RUNTIME_DURATION_INVALID in the tuple for a wrong timeout or wait", async () => {
    createTestServer(pages)
    const room = useRealtime("docs").room("page-1")
    const [timeoutError, timeoutAnswer] = await room.request({}, { timeout: "-1s" })
    expect(timeoutError?.code).toBe("RUNTIME_DURATION_INVALID")
    expect(timeoutAnswer).toBeUndefined()
    const [waitError] = await room.request({}, { wait: "soon" as "1s" })
    expect(waitError?.code).toBe("RUNTIME_DURATION_INVALID")
  })

  it("asks the one browser in the room and resolves its answer", async () => {
    const server = createTestServer(pages)
    const page = await server.connect("page-1")
    await settle()
    const pending = useRealtime("docs").room("page-1").request({ method: "snapshot" }, { wait: "0ms" })
    await settle()
    expect(page.requests).toEqual([{ kind: "request", id: expect.any(String), body: { method: "snapshot" } }])
    answer(page, { ok: true, body: [{ ref: "c1", component: "select" }] })

    await expect(pending).resolves.toEqual([undefined, [{ ref: "c1", component: "select" }]])
  })

  it("names why a request found nobody to answer", async () => {
    const server = createTestServer(pages)
    const [empty] = await useRealtime("docs").room("page-1").request({}, { wait: "0ms" })
    expect(empty?.code).toBe("REALTIME_ROOM_EMPTY")

    await server.connect("page-1")
    await server.connect("page-1")
    await settle()
    const [crowded] = await useRealtime("docs").room("page-1").request({}, { wait: "0ms" })
    expect(crowded).toMatchObject({ code: "REALTIME_ROOM_CROWDED", why: "2 browsers are in the room, and a request goes to one browser only." })

    createTestServer({ access: "public", document: false })
    const [off] = await useRealtime("docs").room("page-1").request({}, { wait: "0ms" })
    expect(off?.code).toBe("REALTIME_ROOM_REQUESTS_OFF")
  })

  it("waits for a browser to join, such as after a reload", async () => {
    const server = createTestServer(pages)
    const pending = useRealtime("docs").room("page-1").request({}, { wait: "2000ms" })
    const page = await server.connect("page-1")
    await expect.poll(() => page.requests.length).toBe(1)
    answer(page, { ok: true, body: "joined" })
    await expect(pending).resolves.toEqual([undefined, "joined"])
  })

  it("wakes an event waiter immediately when a crowded room drops to one browser", async () => {
    const server = createTestServer(pages)
    const first = await server.connect("crowded-wait")
    const second = await server.connect("crowded-wait")
    await settle()
    const pending = useRealtime("docs").room("crowded-wait").request({ op: "ping" }, { wait: "2000ms" })
    second.close()
    await expect.poll(() => first.requests.length).toBe(1)
    answer(first, { ok: true, body: "sole" })
    await expect(pending).resolves.toEqual([undefined, "sole"])
  })

  it("takes the answer only from the browser it asked", async () => {
    const server = createTestServer(pages)
    const page = await server.connect("page-1")
    const other = await server.connect("page-2")
    await settle()
    const pending = useRealtime("docs").room("page-1").request({}, { wait: "0ms", timeout: "200ms" })
    await settle()
    answer(page, { ok: true, body: "forged" }, other.peer)

    const [error] = await pending
    expect(error).toMatchObject({ code: "REALTIME_ROOM_TIMEOUT", why: "The browser did not answer in 0.2 seconds." })
  })

  it("fails at once when the browser leaves, refuses, or the caller aborts", async () => {
    const server = createTestServer(pages)
    const page = await server.connect("page-1")
    await settle()
    const leaving = useRealtime("docs").room("page-1").request({}, { wait: "0ms" })
    await settle()
    page.close()
    expect((await leaving)[0]?.code).toBe("REALTIME_ROOM_EMPTY")

    const again = await server.connect("page-1")
    await settle()
    const refused = useRealtime("docs").room("page-1").request({}, { wait: "0ms" })
    await settle()
    answer(again, { ok: false, why: "This page does not answer requests." })
    expect((await refused)[0]).toMatchObject({ code: "REALTIME_ROOM_REFUSED", why: "The browser could not answer: This page does not answer requests." })

    const controller = new AbortController()
    const aborted = useRealtime("docs").room("page-1").request({}, { wait: "0ms", signal: controller.signal })
    await settle()
    controller.abort()
    expect((await aborted)[0]?.code).toBe("REALTIME_ROOM_ABORTED")
  })

  it("goes through the Durable Object and keeps the error code", async () => {
    const sql = new FakeSql()
    const server = createTestServer(pages, { durable: sql })
    const page = await server.connect("page-1")
    await settle()
    const durableObjects = {
      idFromName: (name: string) => name,
      get: () => ({
        fetch: (request: Request) => {
          expect(request.headers.get("x-vitehub-realtime-request")).toBe("1")
          const inside = new Request(request.url, request) as Request & { runtime?: unknown }
          inside.runtime = { cloudflare: { env: {}, context: { storage: { sql: sql.carrier } } } }
          return server.handler.fetch(inside)
        },
      }),
    }
    const pending = runWithActiveCloudflareEnv({ $DurableObject: durableObjects }, () => useRealtime("docs").room("page-1").request({ method: "query" }, { wait: "0ms" }))
    await expect.poll(() => page.requests.length).toBe(1)
    answer(page, { ok: true, body: { items: [] } })
    await expect(pending).resolves.toEqual([undefined, { items: [] }])

    const [crowded] = await runWithActiveCloudflareEnv({ $DurableObject: durableObjects }, () => useRealtime("docs").room("page-2").request({}, { wait: "0ms" }))
    expect(crowded?.code).toBe("REALTIME_ROOM_EMPTY")
  })

  it("takes the answer through the hooks crossws restores after a Durable Object hibernates", async () => {
    const sql = new FakeSql()
    const server = createTestServer(pages, { durable: sql })
    const page = await server.connect("page-1")
    await settle()
    const pending = useRealtime("docs").room("page-1").request({}, { wait: "0ms" })
    await settle()
    const restored = await server.handler.fetch(new Request("https://example.com/_vitehub/realtime/docs/page-1")) as Response & { crossws?: { message(peer: object, message: { uint8Array(): Uint8Array }): void } }
    const request = page.requests.at(-1)!
    restored.crossws!.message(page.peer, { uint8Array: () => encodeRealtimeRequestFrame({ kind: "answer", id: request.id, ok: true, body: "after hibernation" }) })
    await expect(pending).resolves.toEqual([undefined, "after hibernation"])
  })

  it("settles only the outstanding requests of a restored socket when it closes", async () => {
    const server = createTestServer(pages, { durable: new FakeSql() })
    const page = await server.connect("page-1")
    const other = await server.connect("page-2")
    await settle()
    const room = useRealtime("docs").room("page-1")
    const first = room.request("first")
    const second = room.request("second")
    const third = room.request("third")
    const unrelated = useRealtime("docs").room("page-2").request("other")
    await settle()
    expect(page.requests).toMatchObject([{ body: "first" }, { body: "second" }, { body: "third" }])
    answer(page, { ok: true, body: "early" })
    const restored = await server.handler.fetch(new Request("https://example.com/_vitehub/realtime/docs/page-1")) as Response & { crossws: { close(peer: object): void } }
    restored.crossws.close(page.peer)
    answer(other, { ok: true, body: "late" })
    expect((await first)[0]?.code).toBe("REALTIME_ROOM_EMPTY")
    expect((await second)[0]?.code).toBe("REALTIME_ROOM_EMPTY")
    await expect(third).resolves.toEqual([undefined, "early"])
    await expect(unrelated).resolves.toEqual([undefined, "late"])
  })

  it("lists no person for a socket that outlived hibernation until the browser reconnects", async () => {
    const before = createTestServer(pages)
    const page = await before.connect("page-1")
    await settle()
    const woken = createTestServer(pages)
    const restored = await woken.handler.fetch(new Request("https://example.com/_vitehub/realtime/docs/page-1")) as Response
    sendAwareness({ ...page, response: restored }, { user: { id: "ada", name: "Ada", color: "#0af" } })
    await settle()
    await expect(useRealtime("docs").room("page-1").people()).resolves.toEqual([undefined, []])
    expect(inspectCapabilities(cloudflareCapabilities)?.reasons.people).toContain("until the browser reconnects")
  })

  it("ignores an answer that no request waits for", async () => {
    const server = createTestServer({ access: "public", document: false })
    const page = await server.connect("page-1")
    await settle()
    const hooks = (page.response as Response & { crossws: { message(peer: object, message: { uint8Array(): Uint8Array }): void } }).crossws
    hooks.message(page.peer, { uint8Array: () => encodeRealtimeRequestFrame({ kind: "answer", id: "nobody", ok: true, body: 1 }) })
    await settle()
    expect(page.closed).toBeUndefined()
  })
})

describe("a Definition with scope: \"user\"", () => {
  const perPerson: RealtimePresenceDefinition = {
    access: "public",
    document: false,
    requests: true,
    scope: "user",
    identify: ({ request }) => {
      const id = request.headers.get("x-person")
      return id ? { id } : null
    },
  }

  it("keeps one room per person for the same room id, and asks only the named person's", async () => {
    const server = createTestServer(perPerson)
    const ada = await server.connect("page-1", { headers: { "x-person": "ada" } })
    const grace = await server.connect("page-1", { headers: { "x-person": "grace" } })
    await settle()
    const pending = useRealtime("docs").room("page-1", { user: "ada" }).request({ method: "snapshot" }, { wait: "0ms" })
    await settle()
    expect(ada.requests).toHaveLength(1)
    expect(grace.requests).toHaveLength(0)
    answer(ada, { ok: true, body: "ada's page" })
    await expect(pending).resolves.toEqual([undefined, "ada's page"])

    const forged = useRealtime("docs").room("page-1", { user: "ada" }).request({}, { wait: "0ms", timeout: "200ms" })
    await settle()
    answer(ada, { ok: true, body: "late" }, grace.peer)
    expect((await forged)[0]?.code).toBe("REALTIME_ROOM_TIMEOUT")
    const [empty] = await useRealtime("docs").room("page-1", { user: "edsger" }).request({}, { wait: "0ms" })
    expect(empty?.code).toBe("REALTIME_ROOM_EMPTY")
  })

  it("puts everyone without a session in one anonymous scope", async () => {
    const server = createTestServer(perPerson)
    const visitor = await server.connect("page-1")
    await settle()
    const pending = useRealtime("docs").room("page-1", { user: null }).request({}, { wait: "0ms" })
    await settle()
    expect(visitor.requests).toHaveLength(1)
    answer(visitor, { ok: true, body: "anonymous" })
    await expect(pending).resolves.toEqual([undefined, "anonymous"])
    const [signedIn] = await useRealtime("docs").room("page-1", { user: "ada" }).request({}, { wait: "0ms" })
    expect(signedIn?.code).toBe("REALTIME_ROOM_EMPTY")
  })

  it("refuses a request that names no person", async () => {
    const server = createTestServer(perPerson)
    await server.connect("page-1", { headers: { "x-person": "ada" } })
    await settle()
    const [error] = await useRealtime("docs").room("page-1").request({}, { wait: "0ms" })
    expect(error).toMatchObject({ code: "REALTIME_ROOM_REFUSED" })
    expect(error?.why).toContain("{ user }")
  })

  it("keeps a room id from naming another person's scope", async () => {
    const server = createTestServer(perPerson)
    const ada = await server.connect("page-1", { headers: { "x-person": "ada" } })
    const visitor = await server.connect(encodeURIComponent("user:ada") + "/page-1")
    await settle()
    const pending = useRealtime("docs").room("page-1", { user: "ada" }).request({}, { wait: "0ms" })
    await settle()
    expect(visitor.requests).toHaveLength(0)
    answer(ada, { ok: true, body: "ada" })
    await expect(pending).resolves.toEqual([undefined, "ada"])
  })
})
