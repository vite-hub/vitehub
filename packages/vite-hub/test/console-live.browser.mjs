import assert from "node:assert/strict"
import { test } from "node:test"
import { checkLive, liveApp, liveSessions, rpc } from "./console-live-fixture.mjs"

test("Console shares one draft and keeps it off the public page until publication", { timeout: 240_000 }, async t => {
  await using cleanup = new AsyncDisposableStack()
  const origin = await liveApp(cleanup)
  const sessions = await liveSessions(cleanup, origin)
  const { editor, publisher, viewer } = sessions

  const question = { anchor: { kind: "page" }, body: "Which hour?", subject: { id: "/hello", kind: "page" } }
  assert.equal((await rpc(viewer, origin, "comments.create", question)).status, 403)
  const thread = (await rpc(editor, origin, "comments.create", question)).value
  assert.equal(thread.author.id, "editor")
  const threads = [{ threadId: thread.id, reply: "At noon." }]
  assert.equal((await rpc(publisher, origin, "comments.resolve", { threads })).value[0].status, "resolved")
  assert.equal((await rpc(editor, origin, "comments.get", { threadId: thread.id })).value.messages.at(-1).body, "At noon.")

  const files = [{ filename: "trail.txt", contentType: "text/plain", data: Buffer.from("Short trail").toString("base64") }]
  assert.equal((await rpc(viewer, origin, "media.upload", { section: "content", files })).status, 403)
  const upload = (await rpc(publisher, origin, "media.upload", { section: "content", files })).value.uploads[0]
  assert.equal(upload.file.pathname, "trail.txt")
  const media = await rpc(viewer, origin, "media.action", { section: "content", action: "get", body: { pathname: "trail.txt" } })
  assert.equal(media.value.size, Buffer.byteLength("Short trail"))

  await checkLive(t, sessions, origin)
})
