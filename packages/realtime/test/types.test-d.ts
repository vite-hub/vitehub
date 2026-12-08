import type { H3Event } from "h3"
import { describe, expectTypeOf, it } from "vitest"

import type { Result, ViteHubContext } from "@vite-hub/runtime"
import type {} from "@vite-hub/runtime/internal/h3"

import type { RealtimeAuthorizeContext, RealtimeCheckpoint, RealtimeRequestContext, RealtimeRequestError, RealtimeRequestErrorCode, RealtimeRequestEvent, RealtimeRequestResult, RealtimeRoomRequestErrorCode, RealtimeSaved } from "../src/index.ts"
import { useRealtime } from "../src/server.ts"
import type { RealtimeCapabilities, RealtimePerson, RealtimeRoomErrorCode } from "../src/server.ts"
import type { RealtimeCaretUser } from "../src/vue.ts"
import { defineRealtime } from "../src/index.ts"
import { useRealtimeTiptap } from "../src/vue.ts"

declare const realtime: ReturnType<typeof useRealtimeTiptap>

describe("realtime client result types", () => {
  it("types the codes of each request method", () => {
    expectTypeOf<RealtimeRequestErrorCode>().toEqualTypeOf<
      | "REALTIME_DISABLED"
      | "REALTIME_DISCONNECTED"
      | "REALTIME_INVALID_DOCUMENT"
      | "REALTIME_INVALID_RESPONSE"
      | "REALTIME_MISSING_DOCUMENT"
      | "REALTIME_READ_ONLY"
      | "REALTIME_REQUEST_FAILED"
      | "REALTIME_SOURCE_CHANGED"
      | "REALTIME_SYNC_PENDING"
    >()
    expectTypeOf(realtime.save).returns.toEqualTypeOf<Promise<RealtimeRequestResult<RealtimeSaved>>>()
    expectTypeOf(realtime.history.checkpoint).returns.toEqualTypeOf<Promise<RealtimeRequestResult<RealtimeCheckpoint>>>()
    expectTypeOf(realtime.refresh).returns.toEqualTypeOf<Promise<RealtimeRequestResult<{ digest: string | null, reseeded: boolean }>>>()
    expectTypeOf<RealtimeRequestResult<RealtimeSaved>>().toExtend<Result<RealtimeSaved, RealtimeRequestErrorCode>>()
  })

  it("narrows a checkpoint result by the error element", async () => {
    const [error, checkpoint] = await realtime.history.checkpoint()
    if (error) {
      expectTypeOf(error).toEqualTypeOf<RealtimeRequestError>()
      expectTypeOf(error.code).toEqualTypeOf<RealtimeRequestErrorCode>()
      expectTypeOf(checkpoint).toEqualTypeOf<undefined>()
      // @ts-expect-error A room error goes into the WebSocket stream, not into the request tuple.
      void (error.code === "REALTIME_DOCUMENT_TOO_LARGE")
      return
    }
    expectTypeOf(checkpoint).toEqualTypeOf<RealtimeCheckpoint>()
  })

  it("types the HTTP status of a failed request", async () => {
    const [error] = await realtime.history.checkpoint()
    if (error?.code === "REALTIME_REQUEST_FAILED") {
      expectTypeOf(error.data.status).toEqualTypeOf<number | undefined>()
      void (error.data.status === 409)
    }
    if (error && error.code !== "REALTIME_REQUEST_FAILED") expectTypeOf(error.data).toEqualTypeOf<undefined>()
  })
})

describe("room request result types", () => {
  it("types the codes that the room handle returns", () => {
    expectTypeOf<RealtimeRoomRequestErrorCode>().toEqualTypeOf<
      | "REALTIME_ROOM_ABORTED"
      | "REALTIME_ROOM_CROWDED"
      | "REALTIME_ROOM_ELSEWHERE"
      | "REALTIME_ROOM_EMPTY"
      | "REALTIME_ROOM_REFUSED"
      | "REALTIME_ROOM_REQUESTS_OFF"
      | "REALTIME_ROOM_TIMEOUT"
      | "RUNTIME_DURATION_INVALID"
    >()
    const room = useRealtime("tabs").room("tab-1", { user: "ada" })
    expectTypeOf(room.request).returns.resolves.toEqualTypeOf<Result<unknown, RealtimeRoomRequestErrorCode>>()
    expectTypeOf(room.notify).returns.resolves.toEqualTypeOf<Result<{ delivered: number }, RealtimeRoomErrorCode>>()
    expectTypeOf(room.refresh).returns.resolves.toEqualTypeOf<Result<{ reseeded: boolean }, RealtimeRoomErrorCode>>()
    expectTypeOf(room.people).returns.resolves.toEqualTypeOf<Result<RealtimePerson[], RealtimeRoomErrorCode>>()
    expectTypeOf(useRealtime("tabs").capabilities).toEqualTypeOf<RealtimeCapabilities>()
    // @ts-expect-error A duration is a string such as "30s".
    void room.request({}, { timeout: 30_000 })
  })
})

describe("realtime caret types", () => {
  it("infers the person in the caret options", () => {
    type Carets = NonNullable<Parameters<typeof useRealtimeTiptap>[2]>["carets"]
    const carets: Carets = {
      render: (user) => {
        expectTypeOf(user).toEqualTypeOf<RealtimeCaretUser>()
        return document.createElement("span")
      },
      selectionRender: user => ({ style: `background-color: ${user.color}` }),
    }
    void carets
    // @ts-expect-error A caret is an element, not markup.
    const markup: Carets = { render: (user: RealtimeCaretUser) => `<span>${user.name}</span>` }
    void markup
  })
})

describe("realtime definition types", () => {
  it("gives identify(), origins(), and authorize() the H3 event of the request, with Standard Context", () => {
    expectTypeOf<RealtimeRequestContext["event"]>().toExtend<H3Event>()
    expectTypeOf<RealtimeAuthorizeContext["event"]>().toEqualTypeOf<RealtimeRequestEvent>()
    expectTypeOf<RealtimeRequestEvent["~standard"]["req"]>().toEqualTypeOf<Request>()
    expectTypeOf<RealtimeRequestEvent>().toExtend<ViteHubContext>()
    const findMember = (event: H3Event, request: Request) => event.context.member === request.headers.get("x-member")
    defineRealtime({
      document: false,
      origins: ({ event, request }) => findMember(event, request),
      identify: ({ event, request }) => findMember(event, request) ? { id: "maxi" } : null,
      authorize: ({ event, request }) => findMember(event, request),
    })
  })

  it("leaves document options out of a definition without a document", () => {
    defineRealtime({ authorize: true, document: false })
    // @ts-expect-error A room without a document never saves.
    defineRealtime({ authorize: true, document: false, persistence: false })
    // @ts-expect-error A room without a document has no history.
    defineRealtime({ authorize: true, document: false, history: { checkpoint: true } })
  })

  it("requires one access rule", () => {
    defineRealtime({ authorize: true, document: { workspace: "docs" } })
    defineRealtime({ authorize: ({ mode }) => mode === "read", document: { workspace: "docs" } })
    defineRealtime({ authorize: ({ user }) => user?.id === "ana", document: false })
    defineRealtime({ authorize: ({ user }) => user?.emailVerified === true, document: false })
    defineRealtime({ access: "public", document: { workspace: "docs" }, identify: () => null })
    // @ts-expect-error A definition must say who can read and write its rooms.
    defineRealtime({ document: { workspace: "docs" } })
    // @ts-expect-error identify() alone lets anonymous users in, so it is not an access rule.
    defineRealtime({ document: false, identify: () => null })
    // @ts-expect-error Public rooms have no other access rule.
    defineRealtime({ access: "public", authorize: true, document: false })
    // @ts-expect-error `authorize: true` replaced `auth: true`.
    defineRealtime({ auth: true, document: false })
    // @ts-expect-error Public rooms have no other access rule.
    defineRealtime({ access: "public", authorize: () => true, document: false })
    // @ts-expect-error authorize() returns true to allow; a path that returns nothing would deny.
    defineRealtime({ authorize: ({ mode }) => { if (mode === "write") return true }, document: false })
  })

  it("types the authorization user from its identity source", () => {
    defineRealtime({
      authorize: ({ user }) => {
        expectTypeOf(user?.image).toEqualTypeOf<string | null | undefined>()
        expectTypeOf(user?.createdAt).toEqualTypeOf<Date | undefined>()
        return true
      },
      document: false,
    })
    defineRealtime({
      authorize: ({ user }) => {
        if (user && "createdAt" in user) expectTypeOf(user.createdAt).toBeUnknown()
        return true
      },
      document: false,
      identify: () => ({ createdAt: "2026-01-01T00:00:00Z", id: "member" }),
    })
  })
})
