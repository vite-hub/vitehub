import { describe, expectTypeOf, it } from "vitest"

import { defaultPolicy, defineComments } from "../src/index.ts"

import type { ViteHubContext } from "@vite-hub/runtime"
import type {} from "@vite-hub/runtime/internal/h3"
import type { H3Event } from "h3"
import type { CommentAction, CommentsAuthorizeContext, CommentsErrorCode, CommentsGitHubAccess, CommentsIdentifyContext, CommentsRequestEvent, CommentSubject } from "../src/index.ts"

const comments = defineComments()

it("gives policies the subject and one set of actions", () => {
  expectTypeOf<CommentsAuthorizeContext["subject"]>().toEqualTypeOf<CommentSubject | undefined>()
  expectTypeOf<CommentAction>().toEqualTypeOf<"read" | "write" | "resolve" | "delete">()
  defineComments({ authorize: ({ subject }) => subject?.kind === "page" })
})

it("lets a policy pass development to defaultPolicy()", () => {
  expectTypeOf<CommentsAuthorizeContext["development"]>().toEqualTypeOf<boolean | undefined>()
  defineComments({ authorize: ({ user, development, action }) => defaultPolicy(user, { development }, action) || user?.role === "admin" })
})

it("types GitHub access in a policy alongside custom identity", () => {
  defineComments({
    identify: () => ({ id: "ana" }),
    authorize: ({ user }) => {
      expectTypeOf(user?.github).toEqualTypeOf<CommentsGitHubAccess | undefined>()
      return user?.github?.write === true
    },
  })
})

it("gives identify() a request event with Standard Context and an optional H3 context", () => {
  expectTypeOf<CommentsIdentifyContext["event"]>().toEqualTypeOf<ViteHubContext<{ context?: Record<string, unknown> }>>()
  expectTypeOf<CommentsRequestEvent["~standard"]["req"]>().toEqualTypeOf<Request>()
  expectTypeOf<H3Event>().toExtend<CommentsRequestEvent>()
})

describe("Comments error unions", () => {
  it("types each method with the codes it returns", async () => {
    const [listError] = await comments.list()
    expectTypeOf(listError?.code).toEqualTypeOf<"COMMENTS_NOT_INSTALLED" | "COMMENTS_INVALID_INPUT" | undefined>()
    const [replyError] = await comments.reply("t", { body: "", author: { id: "a", name: "A" } })
    expectTypeOf(replyError?.code).toEqualTypeOf<"COMMENTS_NOT_INSTALLED" | "COMMENTS_NOT_FOUND" | "COMMENTS_INVALID_INPUT" | "COMMENTS_RESOLVED" | undefined>()
    const [resolveError] = await comments.resolve("t", { by: { id: "a" }, ifUpdatedAt: 123 })
    expectTypeOf(resolveError?.code).toEqualTypeOf<"COMMENTS_NOT_INSTALLED" | "COMMENTS_NOT_FOUND" | "COMMENTS_THREAD_CHANGED" | undefined>()
    const [getError, thread] = await comments.get("t")
    if (!getError) expectTypeOf(thread.status).toEqualTypeOf<"open" | "resolved">()
    expectTypeOf<"COMMENTS_FIELD_LOCKED">().toExtend<CommentsErrorCode>()
  })
})
