import type { StandardSchemaV1 } from "@standard-schema/spec"
import { describe, expectTypeOf, it } from "vitest"

import type { Result } from "@vite-hub/runtime"

import { connectRealtimeRoom } from "../src/client.ts"
import { defineRealtime } from "../src/index.ts"
import { useRealtime } from "../src/server.ts"
import type { RealtimeRoomRequestErrorCode } from "../src/server.ts"

declare const notice: StandardSchemaV1<{ kind: "reload", path: string }>
declare const request: StandardSchemaV1<{ want: "title" }>
declare const answer: StandardSchemaV1<{ title: string }>

const tabs = defineRealtime({ access: "public", document: false, requests: true, schema: { notice, request, answer } })
const plain = defineRealtime({ access: "public", document: false })

declare module "../src/types.ts" {
  interface RealtimeDefinitions {
    "schema-tabs": typeof tabs
    "schema-plain": typeof plain
  }
}

describe("realtime schema types", () => {
  it("types the server room bodies from the Definition schema", async () => {
    const room = useRealtime("schema-tabs").room("tab-1")
    await room.notify({ kind: "reload", path: "/a" })
    // @ts-expect-error The notice schema needs `path`.
    await room.notify({ kind: "reload" })
    const result = await room.request({ want: "title" })
    expectTypeOf(result).toEqualTypeOf<Result<{ title: string }, RealtimeRoomRequestErrorCode>>()
    // @ts-expect-error The request schema accepts only `{ want: "title" }`.
    await room.request({ want: "body" })
  })

  it("types the browser room bodies from the Definition schema", () => {
    const room = connectRealtimeRoom("schema-tabs", "tab-1")
    room.onNotice((body) => {
      expectTypeOf(body).toEqualTypeOf<{ kind: "reload", path: string }>()
    })
    room.onRequest((body) => {
      expectTypeOf(body).toEqualTypeOf<{ want: "title" }>()
      return { title: "Home" }
    })
    room.onRequest(async () => ({ title: "Home" }))
    // @ts-expect-error The answer schema needs `title`.
    room.onRequest(() => ({ name: "Home" }))
  })

  it("keeps unknown bodies without a schema", async () => {
    const room = useRealtime("schema-plain").room("room-1")
    await room.notify(42)
    expectTypeOf(await room.request("any")).toEqualTypeOf<Result<unknown, RealtimeRoomRequestErrorCode>>()
    connectRealtimeRoom("other", "room-1").onNotice((body) => {
      expectTypeOf(body).toEqualTypeOf<unknown>()
    })
  })
})
