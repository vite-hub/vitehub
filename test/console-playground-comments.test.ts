import { expect, it } from "vitest"

import { callCommentsFixture } from "../playground/console/comments.ts"

it("gives every reply of the Console playground comments a new message id after earlier messages were deleted", () => {
  const input = { threadId: "thread_pricing_hero" }
  const messages = () => {
    const result = callCommentsFixture("comments.get", input)
    return result?.ok ? (result.value as { messages: { id: string }[] }).messages : []
  }
  callCommentsFixture("comments.reply", { ...input, body: "first" })
  callCommentsFixture("comments.delete", { ...input, messageId: messages()[1]!.id })
  callCommentsFixture("comments.delete", { ...input, messageId: messages()[1]!.id })
  callCommentsFixture("comments.reply", { ...input, body: "second" })
  const ids = messages().map(message => message.id)
  expect(new Set(ids).size).toBe(ids.length)
})
